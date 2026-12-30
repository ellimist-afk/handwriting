import { shapeFor } from "../ink/PenStyle";
import { inkRevision, inkListRevision } from "../ink/StrokeRev";
import type { BBox, InkStroke } from "../ink/Stroke";
import type { HeldTile } from "./InkOverlayAttachedLayer";
import { installMethods } from "./InstallMethods";
import { liveEdgeRoom, placeRegularCamera, regularPanBounds } from "./InkOverlayPanSettle";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { MAX_VIEWPORT_LAYOUT } from "./PinchScale";
import { validCameraScale } from "./ZoomScale";
import { surfaceExtents } from "./SurfaceExtent";
import { BASE_FONT_PX, paperPlan, paperThickness, type PaperPlan } from "./PaperPlan";
import { copyPreviewPaperBackground, foldIntoPitch, fractionOf, offDevicePx, previewPaperCopyable, previewPaperPhase, previewPaperPitch, rulePaperLayers, shiftPaperLayers, wholeLength, type PreviewPaperEnd, type PreviewPaperSource } from "./PaperPan";
import { scrollProbeExtent } from "./ScrollProbe";
import { PAGE_GUIDE_DASH_SCREEN_PX, PageGuideFrame, pageGuideFrameNow } from "./PageGuides";

const PAGE_GUIDES_CLASS = "handwriting-page-guides";
const PAGE_GUIDES_PREVIEWING = "handwriting-page-guides-previewing";
const PAGE_GUIDES_OPEN = "handwriting-page-guides-open";
const guideTalls = new WeakMap<InkOverlayPlugin, number>();
const guidePanes = new WeakMap<InkOverlayPlugin, { cw: number; ch: number; k: number }>();
interface GuideInk {
	path: string | null;
	strokes: readonly InkStroke[] | null;
	generation: number;
	shownMoves: number;
}
const guideInks = new WeakMap<InkOverlayPlugin, GuideInk>();

const pageInk = new WeakMap<InkOverlayPlugin, GuideInk & {
	x: number; y: number; revision: number; listRevision: number;
}>();

function regularTextEnd(this: InkOverlayPlugin): number {
	const view = this.view, scale = view.scaleY > 0 ? view.scaleY : 1;
	return view.lineBlockAt(view.state.doc.length).bottom / scale + (Number.parseFloat(this.contentStyle?.paddingBottom ?? "") || 0);
}

function regularInkReach(o: InkOverlayPlugin, path: string): { x: number; y: number } {
	const stored = inlineInk.strokes(path), generation = inlineInk.generation(path);
	const seen = pageInk.get(o), revision = inkRevision(), listRevision = inkListRevision();
	if (seen && seen.path === path && seen.strokes === stored && seen.generation === generation &&
		seen.shownMoves === o.shownMoves && seen.revision === revision && seen.listRevision === listRevision) return seen;
	let x = 0, y = 0;
	for (const s of o.noteStrokes(path)) {
		const factor = s.widthMode === "uniform" ? 1 : shapeFor(s.tool === "highlighter", s.pressureProfile).maxWidthFactor;
		const radius = s.width * factor / 2;
		for (const p of s.points) {
			x = Math.max(x, p.x + radius);
			y = Math.max(y, p.y + radius);
		}
	}
	const reach = { x, y, path, strokes: stored, generation, shownMoves: o.shownMoves, revision, listRevision };
	pageInk.set(o, reach);
	return reach;
}
function foldUnrounded(v: number, pitch: number): number {
	if (!Number.isFinite(v)) return 0;
	const r = v % pitch;
	return r < 0 ? r + pitch : r + 0;
}

function paperUnit(o: InkOverlayPlugin): number {
	const zoom = Number.parseFloat(o.view?.dom?.style?.zoom ?? "");
	return Number.isFinite(zoom) && zoom > 0 ? 1 / zoom : 1;
}

const writtenRule = (o: InkOverlayPlugin): number => Number.parseFloat(o.paperWritten?.get("--handwriting-paper-rule") ?? "");

function rideBounce(o: InkOverlayPlugin, el: HTMLElement, pitch: number, scrollLeft: number, scrollTop: number): { margin: number; lean: number; left: number; top: number } | null {
	const dpr = o.dpr || 1, kd = o.cssScale * dpr;
	if (!(pitch > 0) || !(Number.isFinite(kd) && kd > 0) || !Number.isFinite(scrollLeft) || !Number.isFinite(scrollTop)) return null;
	const margin = wholeLength((Math.ceil(pitch * kd - 1e-6) + 1) / kd, paperUnit(o), dpr), lean = offDevicePx(margin, kd);
	const left = Math.round(scrollLeft * kd) / kd, top = Math.round(scrollTop * kd) / kd;
	const image = el.style.backgroundImage, position = el.style.backgroundPosition;
	const moved = shiftPaperLayers(image, position, foldUnrounded(margin - lean - left, pitch), foldUnrounded(margin - lean - top, pitch));
	if (!moved) return null;
	if (moved.image !== image) el.style.backgroundImage = moved.image;
	if (moved.position !== position) el.style.backgroundPosition = moved.position;
	return { margin, lean, left, top };
}
import { PAN_MIN_VISIBLE_PX, PAN_FIT_SLACK_PX, OVERSCROLL_GIVE_PX, OVERSCROLL_BOUNCE_MS, PAPER_PROPERTIES, SCALE_EPSILON, committedFloorFor, inkLookKey, inlineInk, type RasterCamera, standInFactorFits, type InkOverlayPlugin } from "./InkOverlay";
import { slideWaits } from "./SlideWaits";
import { HIGHLIGHTER_ALPHA } from "../ink/PenStyle";
import { provideBehindBox } from "../images/NoteImageLayer";

interface HeldRaster {
	src: { pen: HTMLCanvasElement; hl: HTMLCanvasElement | null };
	f: number;
	path: string;
	count: number;
	generation: number;
	shownMoves: number;
	inner: HTMLElement;
	scroll: { x: number; y: number };
	offX: number;
	offY: number;
	rasterScale: number;
	box: string;
	transform: string;
	hidden: [HTMLCanvasElement, string][];
	penTiles: HeldTile[];
	hlTiles: HeldTile[];
	hlWrap: HTMLElement | null;
	lastX: number;
	lastY: number;
	cut: { clip: HTMLElement; sides: [number, number, number, number]; w: number; h: number; in: number; lay: number; at: string } | null;
}

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		refreshPinchConstraint(columnLocal: number | null, contentTopLocal: number | null): void;
		reducePinchConstraint(next: number, settling: boolean): void;
		hideBlankPinchLayers(): void;
		preparePinchComposite(): boolean;
		armPinchLayerRestore(): void;
		writePaperPan(): void;
		beginPreviewPaper(): void;
		writeGridBoxPan(ax: string): void;
		traceSettlePaper(stage: string): void;
		traceSettlePaperFrames(): void;
		watchPaperKind(): void;
		syncGridPaperBox(): void;
		removeGridPaperBox(): void;
		regularPage?: { layer: HTMLElement; el: HTMLElement; path: string; width: number; height: number; scale: number; editorHeight?: number };
		syncRegularPage(held?: boolean): void;
		regularPageWidth(path: string): number;
		regularTextEnd(): number;
		syncPageGuideBox(): void;
		followPageGuideInk(): void;
		writePageGuidePan(): void;
		removePageGuideBox(): void;
		markPageGuidesPreview(on: boolean): void;
		stopPaperKindWatch(): void;
		clearScrollerPan(scroller: HTMLElement): void;
		gridBoxPaperStyle(pitch: number): PreviewPaperSource | null;
		measurePreviewPaperBox(deferPaper?: boolean): void;
		movePreviewPaper(x: number, y: number): void;
		rebasePreviewPaper(): void;
		previewPaperReadout(): { present: boolean; held: boolean; swaps: number; ended: PreviewPaperEnd | null; pitch: number; inset: string; transform: string };
		startPinchGive(from: number, to: number, centroid: { x: number; y: number }): void;
		pinchGiveStep(give: NonNullable<InkOverlayPlugin["pinchGive"]>): void;
		pausePinchGive(): void;
		resumePinchGive(): void;
		pinchGiveFrame(scale: number, give: NonNullable<InkOverlayPlugin["pinchGive"]>): void;
		finishPinchGive(): void;
		updatePaperSpacing(): void;
		writePaperVars(plan: PaperPlan): boolean;
		clearOwnPaperVars(): void;
		paperCssChanged(): void;
		heldRaster?: HeldRaster | null;
		heldRasterClip?: HTMLElement | null;
		heldRasterHlWrap?: HTMLElement | null;
		putUpHeldRaster(clipOnly?: boolean): void;
		heldRasterSource(path: string, cam: RasterCamera, strokes: readonly InkStroke[]): { src: HeldRaster["src"]; f: number; offX: number; offY: number; count: number; generation: number; shownMoves: number; world: BBox; clip: boolean } | null;
		placeHeldRasterCanvases(h: HeldRaster): void;
		writeHeldRaster(x: number, y: number): void;
		followHeldScroll(): void;
		landHeldRaster(deferred: boolean): void;
		takeDownHeldRaster(): void;
	}
}

	function refreshPinchConstraint(this: InkOverlayPlugin, columnLocal: number | null, contentTopLocal: number | null): void {
		const constraint = this.pinchAnchor?.constraint, layout = this.viewportLayout, origin = this.previewHostOrigin;
		const held = this.heldRaster, sd = this.view?.scrollDOM;
		if (held && sd) held.scroll = { x: sd.scrollLeft, y: sd.scrollTop };
		if (!constraint) return;
		constraint.geometry = null;
		if (!layout || !origin?.valid || !this.panSizer()) return;
		const path = this.filePath(), extent = path ? surfaceExtents.get(path) : { x: 0, y: 0 };
		const width = Math.max(layout.columnBox, extent.x * this.fontZoom);
		const height = Math.max(layout.height, this.view.contentHeight / Math.min(1, this.view.scaleY || 1), extent.y * this.fontZoom);
		const scrollLeft = this.view.scrollDOM.scrollLeft, scrollTop = this.view.scrollDOM.scrollTop;
		const residual = this.scrollResidual;
		const paintedLeft = scrollLeft + (residual && residual.left === scrollLeft ? residual.x : 0);
		const naturalLeft = columnLocal === null ? null : columnLocal + paintedLeft * layout.externalScale;
		const naturalTop = contentTopLocal === null ? null : contentTopLocal + scrollTop * layout.externalScale;
		if (![origin.left, origin.top, layout.width, layout.paneHeight, layout.gutterScreen, width, height, layout.externalScale].every(Number.isFinite) ||
			layout.width <= 0 || layout.paneHeight <= 0 || layout.gutterScreen < 0 || !validCameraScale(layout.externalScale) || width < 0 || height < 0) return;
		constraint.geometry = { left: origin.left, top: origin.top, paneWidth: layout.width, paneHeight: layout.paneHeight, gutterScreen: layout.gutterScreen,
			width, pageWidth: this.pageContentWidth(), height, external: layout.externalScale, x: naturalLeft !== null && Number.isFinite(naturalLeft), naturalLeft,
			y: naturalTop !== null && Number.isFinite(naturalTop), naturalTop, centre: (this.zoomCentre ?? 0) * layout.externalScale, scrollLeft, scrollTop };
	}

	function reducePinchConstraint(this: InkOverlayPlugin, next: number, settling: boolean): void {
		const anchor = this.pinchAnchor, constraint = anchor?.constraint;
		if (!anchor || !constraint) return;
		const geometry = constraint.geometry, layout = this.viewportLayout;
		if (geometry && layout && !this.frame.locked && this.scaleGeometryValid !== false &&
			validCameraScale(next) && validCameraScale(next * geometry.external) &&
			validCameraScale(next, layout.width, layout.height) &&
			[layout.width / next, layout.height / next].every(n => Number.isFinite(n) && n >= 0 && n <= MAX_VIEWPORT_LAYOUT)) {
			const bounds = regularPanBounds(this, next);
			const give = settling ? 0 : OVERSCROLL_GIVE_PX * geometry.external;
			const room = !bounds ? null : settling ? { nearX: 0, farX: 0, nearY: 0, farY: 0 } : liveEdgeRoom(this, anchor, give);
			const axis = (client: number, offset: number, focal: number, host: number, local: number | null,
				origin: number, pane: number, gutter: number, extent: number, measured: boolean, naturalInset?: number | null, inset = false,
				pageExtent = extent, horizontal = false): number => {
				if (local === null || !measured) return offset;
				const q = (focal - host) / anchor.fromScale - local;
				if (bounds && room && naturalInset != null) {
					const onPage = naturalInset + (horizontal ? (this.pageShiftAt(next) - this.pageShiftAt(this.pinchScaleNow)) * geometry.external - (geometry.centre ?? 0) : 0);
					const zero = origin + (q + onPage) * next;
					const back = horizontal && !settling && anchor.pageInset != null ? Math.max(0, (anchor.pageInset - onPage) * next + bounds.shiftX) : 0;
					const lo = zero - (horizontal ? bounds.farX + room.farX : bounds.farY + room.farY);
					const hi = zero + (horizontal ? bounds.gx + bounds.nearX + Math.max(give + back, room.nearX) : bounds.gy + room.nearY);
					return Math.max(lo, Math.min(hi, client + offset)) - client;
				}
				const span = pane * geometry.external - gutter;
				const visible = Math.max(0, span - PAN_MIN_VISIBLE_PX);
				const size = extent * next * geometry.external;
				const lower = this.canvasMode && naturalInset != null
					? origin + (q + naturalInset) * next - MAX_VIEWPORT_LAYOUT * next * geometry.external
					: origin + q * next + (size > 0 ? PAN_MIN_VISIBLE_PX - size : -visible);
				const pageSize = pageExtent * next * geometry.external;
				const fits = inset && naturalInset != null && pageSize > 0 && pageSize <= span + PAN_FIT_SLACK_PX;
				const upper = origin + q * next + (!settling || this.canvasMode || naturalInset == null ? visible
					: fits ? Math.max(naturalInset * next, span - pageSize) : naturalInset * next);
				const requested = client + offset;
				if (![lower, upper, requested].every(Number.isFinite)) return offset;
				const accepted = naturalInset == null ? Math.max(lower, Math.min(upper, requested)) : Math.min(upper, Math.max(lower, requested));
				return accepted === requested ? offset : accepted - client;
			};
			constraint.offsetX = axis(constraint.clientX, constraint.offsetX, anchor.focalX, anchor.hostLeft, anchor.columnLocal,
				geometry.left, geometry.paneWidth, geometry.gutterScreen, geometry.width, geometry.x, geometry.naturalLeft, layout.columnInset, geometry.pageWidth, true);
			constraint.offsetY = axis(constraint.clientY, constraint.offsetY, anchor.focalY, anchor.hostTop, anchor.contentTopLocal,
				geometry.top, geometry.paneHeight, 0, geometry.height, geometry.y, geometry.naturalTop);
		}
		anchor.targetX = constraint.clientX + constraint.offsetX;
		anchor.targetY = constraint.clientY + constraint.offsetY;
	}

	function hideBlankPinchLayers(this: InkOverlayPlugin): void {
		this.restorePinchLayers();
		if (this.preparePinchComposite()) return;
		const layers: [HTMLCanvasElement | undefined, boolean | undefined][] = [
			[this.committedCanvas, this.committedBlank], [this.highlightCanvas, this.highlightBlank],
			[this.attachedLayer?.pen, this.attachedLayer?.penBlank], [this.attachedLayer?.hl, this.attachedLayer?.hlBlank],
			[this.wetCanvas, this.wet?.provenBlank], [this.highlightWetCanvas, this.highlightWet?.provenBlank],
			[this.tailCanvas, this.tail?.provenBlank], [this.wetTileCanvas, this.wet?.provenBlank],
		];
		for (const [canvas, blank] of layers) if (blank && canvas?.style && canvas.style.visibility !== "hidden") {
			this.pinchHiddenCanvases.set(canvas,canvas.style.visibility);
			canvas.setCssStyles({ visibility: "hidden" });
		}
		if (this.pinchHiddenCanvases.size) this.armPinchLayerRestore();
	}
	function preparePinchComposite(this: InkOverlayPlugin): boolean {
		const target = this.wetCanvas;
		if (this.frame.locked || this.builder !== null || !this.wet?.provenBlank || !target?.style || !this.winRef?.getComputedStyle) return false;
		const att = this.attachedLayer;
		const layers: [HTMLCanvasElement, boolean][] = [
			[this.highlightCanvas, this.highlightBlank], [this.highlightWetCanvas, this.highlightWet.provenBlank],
			...(att ? [[att.hl, att.hlBlank] as [HTMLCanvasElement, boolean]] : []),
			[this.committedCanvas, this.committedBlank],
			...(att ? [[att.pen, att.penBlank] as [HTMLCanvasElement, boolean]] : []),
			[this.tailCanvas, this.tail.provenBlank],
		];
		const occupied = layers.filter(([,blank]) => !blank);
		if (occupied.length < 2) return false;
		const cam = this.lastPaintCam, path = cam ? this.filePath() : null;
		if (cam && path && this.heldRasterSource(path, cam, this.committedStrokes(this.freeStrokes(path)))) return false;
		this.allocateWet();
		if (!(target.width > 0)) return false;
		const targetStyle = this.winRef.getComputedStyle(target);
		const supported = (style: CSSStyleDeclaration) => style.filter === "none" &&
			style.mixBlendMode === "normal" && style.clipPath === "none";
		if (!supported(targetStyle) || targetStyle.opacity !== "1" || targetStyle.visibility !== "visible" || targetStyle.display === "none") return false;
		const inputs: { canvas: HTMLCanvasElement; opacity: number }[] = [];
		for (const [canvas] of occupied) {
			if (canvas.width !== target.width || canvas.height !== target.height) return false;
			const style = this.winRef.getComputedStyle(canvas), opacity = Number(style.opacity);
			if (style.visibility !== "visible" || style.display === "none") continue;
			if (!supported(style) || !Number.isFinite(opacity) || opacity < 0 || opacity > 1 ||
				style.width !== targetStyle.width || style.height !== targetStyle.height ||
				style.left !== targetStyle.left || style.top !== targetStyle.top ||
				style.transform !== targetStyle.transform || style.transformOrigin !== targetStyle.transformOrigin ||
				style.translate !== targetStyle.translate || style.rotate !== targetStyle.rotate || style.scale !== targetStyle.scale) return false;
			inputs.push({canvas, opacity});
		}
		if (inputs.length < 2) return false;
		const ctx = target.getContext("2d");
		if (!ctx) return false;
		this.pinchComposite = true;
		ctx.save();
		try {
			ctx.setTransform(1,0,0,1,0,0);ctx.globalCompositeOperation = "source-over";ctx.filter = "none";
			for (const {canvas,opacity} of inputs) { ctx.globalAlpha = opacity;ctx.drawImage(canvas,0,0); }
		} catch {
			ctx.restore();this.restorePinchLayers();return false;
		}
		ctx.restore();this.wet.notePixelsChanged();
		for (const [canvas] of layers) if (canvas.style.visibility !== "hidden") { this.pinchHiddenCanvases.set(canvas,canvas.style.visibility);canvas.setCssStyles({ visibility: "hidden" }); }
		if (this.wetTileCanvas?.style && this.wetTileCanvas.style.visibility !== "hidden") { this.pinchHiddenCanvases.set(this.wetTileCanvas,this.wetTileCanvas.style.visibility);this.wetTileCanvas.setCssStyles({ visibility: "hidden" }); }
		this.armPinchLayerRestore();
		return true;
	}
	function armPinchLayerRestore(this: InkOverlayPlugin): void {
		const restore = () => this.restorePinchLayers();
		this.wet.beforeWrite = restore;this.highlightWet.beforeWrite = restore;this.tail.beforeWrite = restore;
	}

	function writePaperPan(this: InkOverlayPlugin): void {
		this.writePageGuidePan();
		const scroller = this.view?.scrollDOM;
		if (!scroller?.style) return;
		const k = this.cssScale;
		const s = Number.isFinite(k) && k > 0 ? 1 / k : 0;
		const carry = this.pinchPreview ? this.paperSnapResidual : null;
		const x = (this.panX() + this.paperColumnDrift) * s - (carry?.x ?? 0), y = this.panY() * s + this.paperRewrapY - (carry?.y ?? 0);
		if (this.previewPaperEl) { this.movePreviewPaper(x, y); return; }
		const pitch = Number.parseFloat(this.paperWritten?.get("--handwriting-paper-pitch") ?? "");
		const kd = k * (this.dpr || 1), rule = Number.parseFloat(this.paperWritten?.get("--handwriting-paper-rule") ?? "");
		const whole = Math.abs(rule * kd - 1) < 1 / 128 && Math.abs(pitch * kd - Math.round(pitch * kd)) < 1 / 128;
		const onPx = (v: number, off: number): number => this.pinchPreview || !whole ? v : Math.round((v - off) * kd) / kd;
		const ax = x === 0 ? "" : `${foldIntoPitch(onPx(x, this.paperSnapResidual.x), pitch)}px`, ay = y === 0 ? "" : `${foldIntoPitch(onPx(y, this.paperSnapResidual.y), pitch)}px`;
		const last = this.paperPanWritten;
		if (last ? last.x === ax && last.y === ay : !ax && !ay) return;
		if (ax) scroller.style.setProperty("--handwriting-paper-pan-x", ax); else scroller.style.removeProperty("--handwriting-paper-pan-x");
		if (ay) scroller.style.setProperty("--handwriting-paper-pan-y", ay); else scroller.style.removeProperty("--handwriting-paper-pan-y");
		this.paperPanWritten = ax || ay ? { x: ax, y: ay } : null;
		this.writeGridBoxPan(ax);
	}

	function beginPreviewPaper(this: InkOverlayPlugin): void {
		const host = this.view?.dom, scroller = this.view?.scrollDOM;
		if (this.previewPaperEl && this.previewPaperRide && this.pinchAnchor) this.rebasePreviewPaper();
		if (this.previewPaperEl || !host?.style || !scroller?.style || scroller.parentElement !== host || !this.winRef?.getComputedStyle) return;
		const cs = this.winRef.getComputedStyle(scroller);
		this.markPageGuidesPreview(true);
		const pitch = previewPaperPitch(cs);
		if (pitch === null || cs.direction !== "ltr" || !previewPaperCopyable(cs, pitch)) return;
		const grid = this.gridBoxPaperStyle(pitch);
		if (this.paperGridBox && !grid) return;
		this.clearScrollerPan(scroller);
		const el = createDiv({ cls: "handwriting-paper-preview" });
		copyPreviewPaperBackground(el, cs, grid);
		this.previewPaperEl = el;
		this.previewPaperPitch = pitch;
		this.previewPaperPhaseX = previewPaperPhase(cs, "--handwriting-paper-phase-x");
		this.previewPaperPhaseY = previewPaperPhase(cs, "--handwriting-paper-phase");
		this.previewPaperInset = "";
		this.previewPaperTransform = "";
		this.previewPaperHint = "";
		this.previewPaperRule = writtenRule(this);
		this.previewPaperSize = "";
		this.paperScrollLeft = scroller.scrollLeft;
		this.paperScrollTop = scroller.scrollTop;
		this.previewPaperRide = this.pinchAnchor ? null : rideBounce(this, el, pitch, this.paperScrollLeft, this.paperScrollTop);
		this.measurePreviewPaperBox();
		host.insertBefore(el, scroller);
		scroller.classList.add("handwriting-paper-previewing");
		this.previewPaperSwaps++;
		this.writePaperPan();
	}

	function writeGridBoxPan(this: InkOverlayPlugin, ax: string): void {
		const box = this.paperGridBox;
		if (!box?.style || ax === this.paperGridBoxPanX) return;
		if (ax) box.style.setProperty("--handwriting-paper-pan-x", ax); else box.style.removeProperty("--handwriting-paper-pan-x");
		this.paperGridBoxPanX = ax;
	}

	function traceSettlePaper(this: InkOverlayPlugin, stage: string): void {
		const scroller = this.view?.scrollDOM, host = this.view?.dom;
		if (!scroller?.style || !host?.style) return;
		const n = (v: number | null | undefined) => v == null || !Number.isFinite(v) ? "-" : v.toFixed(2);
		const v = (s: string | undefined | null) => s ? s.replace(/\s+/g, "") : "-";
		const t = performance.now(), since = Number.isFinite(this.settlePaperT0) ? t - this.settlePaperT0 : Number.NaN;
		const el = this.previewPaperEl, anchor = this.pinchAnchor ?? this.panAnchorHold;
		scrollProbeExtent(`settle paper ${stage} t ${t.toFixed(1)} since ${n(since)} scroll ${n(scroller.scrollLeft)},${n(scroller.scrollTop)}`
			+ ` sizer ${v(this.panSizer()?.style.transform)} ink ${v(this.inkLayer?.style.transform)}`
			+ ` pan ${v(scroller.style.getPropertyValue("--handwriting-paper-pan-x"))},${v(scroller.style.getPropertyValue("--handwriting-paper-pan-y"))}`
			+ ` phase ${v(host.style.getPropertyValue("--handwriting-paper-phase-x"))},${v(host.style.getPropertyValue("--handwriting-paper-phase"))}`
			+ ` preview ${el ? (el.isConnected ? "up" : "held") : "down"} transform ${v(this.previewPaperTransform)} inset ${v(this.previewPaperInset)}`
			+ ` gridbox ${this.paperGridBox ? this.paperGridBoxPanX || "0" : "none"} origin ${n(this.paperOriginLeft)},${n(this.paperOriginLayout)}`
			+ ` drift ${n(this.paperColumnDrift)},${n(this.paperRewrapY)} residual ${n(this.paperSnapResidual.x)},${n(this.paperSnapResidual.y)}`
			+ ` viewpan ${n(this.panX())},${n(this.panY())} scale ${this.cssScale.toFixed(4)}`
			+ ` column preview ${n(this.previewColumnLocal)} anchor ${n(anchor?.columnLocal)} anchorScroll ${n(anchor?.scrollLeft)}`);
	}

	function traceSettlePaperFrames(this: InkOverlayPlugin): void {
		const win = this.winRef;
		if (!win?.requestAnimationFrame) return;
		if (this.settlePaperRaf !== 0) win.cancelAnimationFrame(this.settlePaperRaf);
		let frame = 0;
		const step = (): void => {
			this.settlePaperRaf = 0;
			if (!diagnosticsEnabled() || !this.view?.scrollDOM) return;
			this.traceSettlePaper(`frame ${++frame}`);
			if (frame < 12) this.settlePaperRaf = win.requestAnimationFrame(step);
		};
		this.settlePaperRaf = win.requestAnimationFrame(step);
	}

	function watchPaperKind(this: InkOverlayPlugin): void {
		const doc = this.view?.dom?.ownerDocument;
		if (this.paperKindWatch.length || !doc?.body || typeof MutationObserver === "undefined") return;
		const queue = (): void => { this.syncGridPaperBox(); };
		const body = new MutationObserver(queue);
		body.observe(doc.body, { attributes: true, attributeFilter: ["class"] });
		const note = new MutationObserver(queue);
		note.observe(doc.body, { attributes: true, attributeFilter: ["data-handwriting-paper"], subtree: true });
		this.paperKindWatch = [body, note];
	}

	function syncGridPaperBox(this: InkOverlayPlugin): void {
		const scroller = this.view?.scrollDOM;
		if (!scroller?.isConnected) { this.removeGridPaperBox(); return; }
		if (this.pinchPreview || !this.winRef?.getComputedStyle) return;
		this.watchPaperKind();
		const wanted = this.winRef.getComputedStyle(scroller).getPropertyValue("--handwriting-paper-grid").trim() === "1";
		if (!wanted) { this.removeGridPaperBox(); return; }
		if (!this.paperGridBox) {
			if (this.winRef.getComputedStyle(scroller).position === "static") {
				scroller.setCssStyles({ position: "relative" });
				this.scrollPositionPatched = true;
			}
			const box = scroller.createDiv({ cls: "handwriting-paper-grid-column" });
			scroller.insertBefore(box, scroller.firstChild);
			scroller.classList.add("handwriting-paper-grid-split");
			this.paperGridBox = box;
			this.paperGridBoxSize = null;
			this.paperGridBoxPanX = "";
			const pan = this.paperPanWritten;
			if (pan?.x) this.writeGridBoxPan(pan.x);
		}
		const { w, h } = paperBoxArea(this, scroller);
		const size = `${w},${h}`;
		if (size === this.paperGridBoxSize) return;
		this.paperGridBoxSize = size;
		this.paperGridBox.setCssStyles({ width: `${w}px`, height: `${h}px` });
	}

	function paperBoxArea(o: InkOverlayPlugin, scroller: HTMLElement): { w: number; h: number } {
		let sizer: Element | null = scroller.firstElementChild;
		while (sizer && (sizer === o.paperGridBox || sizer === o.pageGuideBox || sizer === behindPictureBoxes.get(o))) sizer = sizer.nextElementSibling;
		const contentW = sizer instanceof HTMLElement ? sizer.offsetLeft + sizer.offsetWidth : 0;
		const contentH = sizer instanceof HTMLElement ? sizer.offsetTop + sizer.offsetHeight : 0;
		const grantedW = Number.isFinite(o.spacerLeft) ? o.spacerLeft + 1 : 0;
		const grantedH = Number.isFinite(o.spacerTop) ? o.spacerTop + 1 : 0;
		return { w: Math.max(scroller.clientWidth, contentW, grantedW), h: Math.max(scroller.clientHeight, contentH, grantedH) };
	}

	const behindPictureBoxes = new WeakMap<InkOverlayPlugin, HTMLElement>();
	const BEHIND_PICTURES_CLASS = "handwriting-picture-behind";

	function behindPictureBox(o: InkOverlayPlugin): HTMLElement | null {
		const scroller = o.view?.scrollDOM;
		if (!scroller?.isConnected || typeof scroller.insertBefore !== "function") return null;
		const held = behindPictureBoxes.get(o);
		if (held?.parentElement === scroller) return held;
		held?.remove();
		if (o.winRef?.getComputedStyle?.(scroller).position === "static") {
			scroller.setCssStyles({ position: "relative" });
			o.scrollPositionPatched = true;
		}
		const box = scroller.createDiv({ cls: BEHIND_PICTURES_CLASS });
		box.setAttribute("aria-hidden", "true");
		box.setCssStyles({ inset: "0", contain: "layout" });
		let content: Element | null = scroller.firstElementChild;
		while (content && (content === o.paperGridBox || content === o.pageGuideBox)) content = content.nextElementSibling;
		if (content !== box) scroller.insertBefore(box, content);
		behindPictureBoxes.set(o, box);
		return box;
	}

	function removeBehindPictureBox(o: InkOverlayPlugin): void {
		behindPictureBoxes.get(o)?.remove();
		behindPictureBoxes.delete(o);
	}

	provideBehindBox(behindPictureBox, removeBehindPictureBox);

	function guideFrameOf(o: InkOverlayPlugin, column: number): PageGuideFrame | null {
		const path = o.filePath();
		const strokes = path ? o.noteStrokes(path) : [];
		const foot = o.view.lineBlockAt(o.view.state.doc.length).bottom;
		return pageGuideFrameNow(column, strokes, Number.isFinite(o.fontZoom) && o.fontZoom > 0 ? o.fontZoom : 1, foot);
	}

	function syncPageGuideBox(this: InkOverlayPlugin): void {
		const scroller = this.view?.scrollDOM;
		if (!scroller?.isConnected) { this.removePageGuideBox(); return; }
		if (this.pinchPreview || !this.winRef?.getComputedStyle) return;
		guideInks.set(this, guideInkOf(this));
		const column = this.viewportLayout?.columnBox ?? 0;
		const frame = this.canvasMode && column > 0 ? guideFrameOf(this, column) : null;
		const pitch = frame?.pitch ?? Number.NaN, pageW = frame?.width ?? Number.NaN;
		const left = this.paperOriginLeft;
		if (!frame || !(pitch > 0) || !(pageW > 0) || left === null || !Number.isFinite(left)) { this.removePageGuideBox(); return; }
		if (!this.pageGuideBox) {
			if (this.winRef.getComputedStyle(scroller).position === "static") {
				scroller.setCssStyles({ position: "relative" });
				this.scrollPositionPatched = true;
			}
			const box = scroller.createDiv({ cls: PAGE_GUIDES_CLASS });
			if (this.pageGuidesPreviewing) box.classList.add(PAGE_GUIDES_PREVIEWING);
			scroller.insertBefore(box, this.paperGridBox?.parentElement === scroller ? this.paperGridBox.nextElementSibling : scroller.firstElementChild);
			this.pageGuideBox = box;
			this.pageGuideBoxKey = null;
			this.pageGuidePanWritten = null;
		}
		const { w, h } = paperBoxArea(this, scroller);
		const origin = this.paperOriginLayout;
		const top = Math.round(((origin !== null && Number.isFinite(origin) && origin > 0 ? origin : 0) + frame.top) * 1000) / 1000;
		const px = Math.round(pitch * 1000) / 1000;
		const x = Math.round((left + frame.left) * 1000) / 1000;
		const full = Math.round(pageW * 1000) / 1000;
		this.pageGuideArea = { x, full, w, top, h };
		guideTalls.set(this, Math.floor(frame.pages * pitch * 1000) / 1000);
		guidePanes.set(this, { cw: scroller.clientWidth, ch: scroller.clientHeight, k: this.cssScale });
		const k = this.cssScale;
		const dash = Math.round((PAGE_GUIDE_DASH_SCREEN_PX / (Number.isFinite(k) && k > 0 ? k : 1)) * 1000) / 1000;
		const pages = Number.isFinite(frame.pages) && frame.pages >= 1 ? Math.floor(frame.pages) : 1;
		const key = `${x},${top},${px},${dash},${pages}`;
		if (key !== this.pageGuideBoxKey) {
			this.pageGuideBoxKey = key;
			this.pageGuideBox.setCssStyles({ left: `${x}px`, top: `${top}px` });
			this.pageGuideBox.style.setProperty("--handwriting-page-guide-pitch", `${px}px`);
			this.pageGuideBox.style.setProperty("--handwriting-page-guide-dash", `${dash}px`);
			this.pageGuideBox.style.setProperty("--handwriting-page-guide-gap", `${dash}px`);
			const lines = guideLines(pages);
			this.pageGuideBox.style.setProperty("--handwriting-page-guide-lines-image", lines.image);
			this.pageGuideBox.style.setProperty("--handwriting-page-guide-lines-size", lines.size);
			this.pageGuideBox.style.setProperty("--handwriting-page-guide-lines-position", lines.position);
			this.pageGuideBox.style.setProperty("--handwriting-page-guide-preview-image", GUIDE_PREVIEW_LOOK.image);
			this.pageGuideBox.style.setProperty("--handwriting-page-guide-preview-size", GUIDE_PREVIEW_LOOK.size);
			this.pageGuideBox.style.setProperty("--handwriting-page-guide-preview-position", GUIDE_PREVIEW_LOOK.position);
		}
		this.writePageGuidePan();
	}

	const GUIDE_PREVIEW_LOOK = {
		image: "var(--handwriting-page-guide-side), var(--handwriting-page-guide-right), var(--handwriting-page-guide-lines-image)",
		size: "var(--handwriting-paper-rule, 1px) 100%, var(--handwriting-paper-rule, 1px) 100%, var(--handwriting-page-guide-lines-size)",
		position: "left top, right top, var(--handwriting-page-guide-lines-position)",
	};

	function guideLines(pages: number): { image: string; size: string; position: string } {
		const rule = "var(--handwriting-paper-rule, 1px)";
		const image = ["var(--handwriting-page-guide-end)"];
		const size = [`100% ${rule}`];
		const position = ["left top"];
		for (let n = 1; n <= pages; n++) {
			image.push("var(--handwriting-page-guide-end)");
			size.push(`100% ${rule}`);
			position.push(`left calc(${n} * var(--handwriting-page-guide-pitch, 979.2px) - ${rule})`);
		}
		return { image: image.join(", "), size: size.join(", "), position: position.join(", ") };
	}

	function guideInkOf(o: InkOverlayPlugin): GuideInk {
		const path = o.filePath();
		return path
			? { path, strokes: inlineInk.strokes(path), generation: inlineInk.generation(path), shownMoves: o.shownMoves }
			: { path: null, strokes: null, generation: -1, shownMoves: o.shownMoves };
	}


	function syncRegularPage(this: InkOverlayPlugin, held = false): void {
		const layout = this.viewportLayout, scroller = this.view?.scrollDOM;
		const k = this.pinchScaleNow, scale = this.cssScale;
		const path = layout && !this.canvasMode && k !== 1 && this.noteZoomOn() ? this.filePath() : null;
		let page = this.regularPage;
		if (page && (page.path !== path || page.layer.parentElement !== scroller)) {
			page.layer.remove();
			this.regularPage = page = undefined;
		}
		if (!path && !this.pinchPreview && this.zoomCentre && !this.frame?.locked && !this.builder) { this.zoomCentre = 0; this.writeZoomCentre(); }
		if (!path || !layout || !scroller?.isConnected || !(scale > 0) || !(layout.externalScale > 0) ||
			!Number.isFinite(layout.gutterScreen) || !(layout.width > 0 && layout.height > 0)) return;
		if (!page || (!this.pinchPreview && !this.pageContact)) {
			if (k > 1 && !this.pinchPreview) {
				const style = this.winRef.getComputedStyle(scroller);
				const border = (parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.borderRightWidth) || 0);
				layout.gutterScreen = Math.max(0, scroller.offsetWidth - scroller.clientWidth - border) * scale;
				this.measureBlockLeftEdge();
			}
			const ink = regularInkReach(this, path);
			const top = this.paperOriginLayout ?? 0;
			const width = this.regularPageWidth(path);
			const room = top + surfaceExtents.get(path).y * this.fontZoom;
			const height = Math.max(layout.height, top + this.regularTextEnd(), top + ink.y * this.fontZoom, room);
			if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) return;
			if (!page) {
				const layer = scroller.createDiv({ cls: "handwriting-regular-layer" });
				const el = layer.createDiv({ cls: "handwriting-regular-page" });
				el.setAttribute("aria-hidden", "true");
				this.regularPage = page = { layer, el, path, width: 0, height: 0, scale: 0 };
				el.style.transform = `translate(${this.panX() / scale}px,${this.panY() / scale}px)`;
				this.writeZoomCentre();
			}
			page.editorHeight = this.view.contentHeight;
			if (width !== page.width || height !== page.height) {
				const old = page.scale === scale && height !== page.height && !this.panAnchorHold &&
					!this.bounceState && !slideWaits(this) && !this.frame.locked && !this.router?.assistEngaged && !this.router?.flingRaf
					? regularPanBounds(this) : null;
				page.el.setCssStyles({ width: `${width}px`, height: `${height}px` });
				const was = page.height;
				page.width = width;
				page.height = height;
				if (old) {
					const y = old.top - this.viewportPan.y, edge = old.farY - old.gy;
					const r = this.scrollResidual;
					const prior = (r.top + r.y) * scale - this.viewportPan.y - edge;
					const gap = held || (height === room && page.height > was) ? 0 : y > edge && prior > 0 ? prior : y - edge;
					if (gap > 0 || y > regularPanBounds(this)!.farY) {
						placeRegularCamera(this, (old.left - this.viewportPan.x) / scale, y / scale, gap > 0 ? gap : undefined);
					}
				}
			}
		}
		if (scale !== page.scale) {
			page.el.style.setProperty("--handwriting-page-line", `${1 / scale}px`);
			page.scale = scale;
		}
	}

	function regularPageWidth(this: InkOverlayPlugin, path: string): number {
		const layout = this.viewportLayout;
		if (!layout || !(layout.externalScale > 0)) return 0;
		const ink = regularInkReach(this, path);
		const left = (this.paperOriginLeft ?? 0) - (this.paperOriginCentre ?? 0);
		return Math.max(layout.width - layout.gutterScreen / layout.externalScale, ink.x > 0 ? left + ink.x * this.fontZoom : 0);
	}

	function followPageGuideInk(this: InkOverlayPlugin): void {
		if (this.regularPage || (!this.canvasMode && this.pinchScaleNow !== 1)) syncRegularPage.call(this);
		else if (this.canvasMode && this.pinchScaleNow > 1 && this.viewportLayout && !this.pinchPreview && !this.pageContact) this.measureBlockLeftEdge();
		if (!this.canvasMode && !this.pageGuideBox) return;
		const seen = guideInks.get(this), now = guideInkOf(this);
		if (seen && seen.path === now.path && seen.generation === now.generation && seen.shownMoves === now.shownMoves && sameList(seen.strokes, now.strokes)) return;
		this.syncPageGuideBox();
	}

	function sameList(a: readonly InkStroke[] | null, b: readonly InkStroke[] | null): boolean {
		if (a === b) return true;
		if (!a || !b || a.length !== b.length) return false;
		for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
		return true;
	}

	function writePageGuidePan(this: InkOverlayPlugin): void {
		const box = this.pageGuideBox, area = this.pageGuideArea;
		if (!box?.style || !area) return;
		const k = this.cssScale;
		const s = Number.isFinite(k) && k > 0 ? 1 / k : 0;
		const drift = Number.isFinite(this.paperColumnDrift) ? this.paperColumnDrift : 0;
		const rewrap = Number.isFinite(this.paperRewrapY) ? this.paperRewrapY : 0;
		const tx = (this.panX() + drift) * s, ty = this.panY() * s + rewrap;
		const transform = tx === 0 && ty === 0 ? "" : `translate(${tx}px,${ty}px)`;
		const pane = guidePanes.get(this);
		const grow = pane && Number.isFinite(pane.k) && pane.k > 0 && s > 0 ? pane.k * s : 1;
		const areaW = pane ? Math.max(area.w, pane.cw * grow) : area.w, areaH = pane ? Math.max(area.h, pane.ch * grow) : area.h;
		const cut = Math.min(area.full, Math.floor((areaW - area.x - tx) * 1000) / 1000);
		const open = cut < area.full;
		const width = `${Math.max(0, cut)}px`;
		const height = `${Math.max(0, Math.min(guideTalls.get(this) ?? Number.POSITIVE_INFINITY, Math.floor((areaH - area.top - ty) * 1000) / 1000))}px`;
		const last = this.pageGuidePanWritten;
		if (last?.transform !== transform) box.style.transform = transform;
		if (last?.width !== width || last.height !== height) box.setCssStyles({ width, height });
		if (box.classList.contains(PAGE_GUIDES_OPEN) !== open) box.classList.toggle(PAGE_GUIDES_OPEN, open);
		this.pageGuidePanWritten = { transform, width, height, open };
	}

	function markPageGuidesPreview(this: InkOverlayPlugin, on: boolean): void {
		if (this.pageGuidesPreviewing === on) return;
		this.pageGuidesPreviewing = on;
		this.pageGuideBox?.classList.toggle(PAGE_GUIDES_PREVIEWING, on);
		if (!on) this.writePageGuidePan();
	}

	function removePageGuideBox(this: InkOverlayPlugin): void {
		if (!this.pageGuideBox) return;
		this.pageGuideBox.remove();
		this.pageGuideBox = null;
		this.pageGuideBoxKey = null;
		this.pageGuideArea = null;
		guideTalls.delete(this);
		this.pageGuidePanWritten = null;
	}

	function removeGridPaperBox(this: InkOverlayPlugin): void {
		if (!this.paperGridBox) return;
		this.paperGridBox.parentElement?.classList.remove("handwriting-paper-grid-split");
		this.paperGridBox.remove();
		this.paperGridBox = null;
		this.paperGridBoxSize = null;
		this.paperGridBoxPanX = "";
	}

	function stopPaperKindWatch(this: InkOverlayPlugin): void {
		for (const observer of this.paperKindWatch) observer.disconnect();
		this.paperKindWatch = [];
		if (this.paperKindFrame !== null) { this.winRef?.cancelAnimationFrame?.(this.paperKindFrame); this.paperKindFrame = null; }
	}

	function clearScrollerPan(this: InkOverlayPlugin, scroller: HTMLElement): void {
		if (scroller.style.getPropertyValue("--handwriting-paper-pan-x")) scroller.style.removeProperty("--handwriting-paper-pan-x");
		if (scroller.style.getPropertyValue("--handwriting-paper-pan-y")) scroller.style.removeProperty("--handwriting-paper-pan-y");
		this.paperPanWritten = null;
		this.writeGridBoxPan("");
	}

	function gridBoxPaperStyle(this: InkOverlayPlugin, pitch: number): PreviewPaperSource | null {
		const box = this.paperGridBox;
		if (!box?.isConnected || !this.winRef?.getComputedStyle) return null;
		const cs = this.winRef.getComputedStyle(box);
		return previewPaperCopyable({ backgroundImage: cs.backgroundImage, backgroundAttachment: "local", backgroundSize: cs.backgroundSize }, pitch) ? cs : null;
	}

	function measurePreviewPaperBox(this: InkOverlayPlugin, deferPaper = false): void {
		const host = this.view?.dom, scroller = this.view?.scrollDOM;
		if (!this.previewPaperEl || !host || !scroller) return;
		const top = scroller.offsetTop + scroller.clientTop, left = scroller.offsetLeft + scroller.clientLeft;
		const right = host.clientWidth - (left + scroller.clientWidth), bottom = host.clientHeight - (top + scroller.clientHeight);
		const box = this.previewPaperBox, kd = this.cssScale * (this.dpr || 1), span = this.previewPaperSpan ?? { width: Number.NaN, height: Number.NaN };
		const width = scroller.clientWidth, height = scroller.clientHeight;
		if (box && box.top === top && box.right === right && box.bottom === bottom && box.left === left && kd === this.previewPaperKd
			&& span.width === width && span.height === height) return;
		this.previewPaperBox = { top, right, bottom, left };
		this.previewPaperSpan = { width, height };
		this.previewPaperKd = kd;
		if (deferPaper) { this.previewPaperBoxDirty = true; return; }
		this.writePaperPan();
	}

	function movePreviewPaper(this: InkOverlayPlugin, x: number, y: number): void {
		const el = this.previewPaperEl, box = this.previewPaperBox, pitch = this.previewPaperPitch;
		const kd = this.cssScale * (this.dpr || 1);
		if (!el || !box || !(pitch > 0) || !(Number.isFinite(kd) && kd > 0)) return;
		const hint = this.liveForm && this.pinchScaleNow < 1 ? "auto" : "";
		if (hint !== (this.previewPaperHint ?? "")) { el.style.willChange = hint; this.previewPaperHint = hint; }
		const own = writtenRule(this), zooms = this.liveForm || (this.liveFormOff && this.pinchPreview), rule = zooms ? paperThickness("rule", this.paperFontPx / BASE_FONT_PX, kd) : own;
		if (own > 0 && rule !== this.previewPaperRule) {
			const image = el.style.backgroundImage, ruled = rulePaperLayers(image, this.previewPaperRule, rule);
			if (ruled !== image) { el.style.backgroundImage = ruled; this.previewPaperRule = rule; }
		}
		const ride = this.previewPaperRide;
		if (ride) {
			const unit = paperUnit(this), hair = unit / 256, m = ride.margin, span = this.previewPaperSpan ?? { width: 0, height: 0 };
			const w = wholeLength(span.width + 2 * m, unit, this.dpr || 1), h = wholeLength(span.height + 2 * m, unit, this.dpr || 1);
			const rideInset = `${box.top - m - hair}px auto auto ${box.left - m - hair}px`;
			if (rideInset !== this.previewPaperInset) { el.style.inset = rideInset; this.previewPaperInset = rideInset; }
			const size = `${w + hair}px ${h + hair}px`;
			if (size !== this.previewPaperSize) { el.style.width = `${w + hair}px`; el.style.height = `${h + hair}px`; this.previewPaperSize = size; }
			const place = (v: number): number => {
				const t = Number.isFinite(v) ? v % pitch : 0;
				return Math.abs(t) * kd < 1e-3 ? 0 : t;
			};
			const since = (now: number, then: number): number => Number.isFinite(now) ? Math.round(now * kd) / kd - then : 0;
			const rideTransform = `translate(${place(x - since(this.paperScrollLeft, ride.left)) + ride.lean}px, ${place(y - since(this.paperScrollTop, ride.top)) + ride.lean}px)`;
			if (rideTransform !== this.previewPaperTransform) { el.style.transform = rideTransform; this.previewPaperTransform = rideTransform; }
			return;
		}
		if (this.previewPaperSize) { el.style.removeProperty("width"); el.style.removeProperty("height"); this.previewPaperSize = ""; }
		const margin = (Math.ceil(pitch * kd - 1e-6) + 1) / kd;
		const zoomedIn = this.cssScale > 1 + SCALE_EPSILON, lp = this.dpr || 1;
		const side = (edge: number): number => zoomedIn ? Math.floor((edge - margin) * lp + 1e-6) / lp : edge - margin;
		const insetTop = side(box.top), insetLeft = side(box.left);
		const inset = `${insetTop}px ${side(box.right)}px ${side(box.bottom)}px ${insetLeft}px`;
		if (inset !== this.previewPaperInset) { el.style.inset = inset; this.previewPaperInset = inset; }
		const scroller = this.view?.scrollDOM;
		if (!Number.isFinite(this.paperScrollLeft) || !Number.isFinite(this.paperScrollTop)) { this.paperScrollLeft = scroller?.scrollLeft ?? 0; this.paperScrollTop = scroller?.scrollTop ?? 0; }
		const fx = fractionOf(this.previewPaperPhaseX * kd), fy = fractionOf(this.previewPaperPhaseY * kd);
		const tx = (Math.round(foldIntoPitch(x - this.paperScrollLeft + margin, pitch) * kd + fx) - fx) / kd;
		const ty = (Math.round(foldIntoPitch(y - this.paperScrollTop + margin, pitch) * kd + fy) - fy) / kd;
		const transform = zoomedIn
			? `translate(${foldUnrounded(x - this.paperScrollLeft + box.left - insetLeft, pitch)}px, ${foldUnrounded(y - this.paperScrollTop + box.top - insetTop, pitch)}px)`
			: `translate(${tx}px, ${ty}px)`;
		if (transform !== this.previewPaperTransform) { el.style.transform = transform; this.previewPaperTransform = transform; }
	}

	function rebasePreviewPaper(this: InkOverlayPlugin): void {
		const el = this.previewPaperEl, scroller = this.view?.scrollDOM;
		if (!el || !scroller?.style || !this.winRef?.getComputedStyle) return;
		scroller.classList.remove("handwriting-paper-previewing");
		this.clearScrollerPan(scroller);
		const cs = this.winRef.getComputedStyle(scroller);
		const pitch = previewPaperPitch(cs);
		const grid = pitch === null ? null : this.gridBoxPaperStyle(pitch);
		const copyable = pitch !== null && previewPaperCopyable(cs, pitch) && !(this.paperGridBox && !grid);
		if (copyable) { copyPreviewPaperBackground(el, cs, grid); this.previewPaperRule = writtenRule(this); }
		scroller.classList.add("handwriting-paper-previewing");
		if (!copyable) { this.endPreviewPaper("settle"); return; }
		this.previewPaperPitch = pitch;
		this.previewPaperPhaseX = previewPaperPhase(cs, "--handwriting-paper-phase-x");
		this.previewPaperPhaseY = previewPaperPhase(cs, "--handwriting-paper-phase");
		this.paperScrollLeft = scroller.scrollLeft;
		this.paperScrollTop = scroller.scrollTop;
		this.previewPaperRide = !this.pinchAnchor || this.previewPaperHandoff ? rideBounce(this, el, pitch, this.paperScrollLeft, this.paperScrollTop) : null;
		this.previewPaperBox = null;
		this.measurePreviewPaperBox();
	}

	function previewPaperReadout(this: InkOverlayPlugin): { present: boolean; held: boolean; swaps: number; ended: PreviewPaperEnd | null; pitch: number; inset: string; transform: string } {
		return { present: !!this.previewPaperEl?.isConnected, held: !!this.previewPaperEl, swaps: this.previewPaperSwaps, ended: this.previewPaperEnded,
			pitch: this.previewPaperEl ? this.previewPaperPitch : 0, inset: this.previewPaperInset, transform: this.previewPaperTransform };
	}

	function startPinchGive(this: InkOverlayPlugin, from: number, to: number, centroid: { x: number; y: number }): void {
		if (this.pinchRaf !== 0) { this.winRef.cancelAnimationFrame(this.pinchRaf); this.pinchRaf = 0; }
		const sd = this.view.scrollDOM;
		const give = { from, to, startedAt: performance.now(), raf: 0, centroid: { x: centroid.x, y: centroid.y }, stepping: false, scrollLeft: sd.scrollLeft, scrollTop: sd.scrollTop, paused: false };
		this.pinchGive = give;
		give.raf = this.winRef.requestAnimationFrame(() => this.pinchGiveStep(give));
	}

	function pinchGiveStep(this: InkOverlayPlugin, give: NonNullable<InkOverlayPlugin["pinchGive"]>): void {
		if (this.pinchGive !== give || give.paused) return;
		give.raf = 0;
		const t = Math.min(1, Math.max(0, (performance.now() - give.startedAt) / OVERSCROLL_BOUNCE_MS));
		if (t >= 1) { this.finishPinchGive(); return; }
		this.pinchGiveFrame(give.to + (give.from - give.to) * (1 - t) ** 3, give);
		if (this.pinchGive === give && !give.paused) give.raf = this.winRef.requestAnimationFrame(() => this.pinchGiveStep(give));
	}

	function pausePinchGive(this: InkOverlayPlugin): void {
		const give = this.pinchGive;
		if (!give || give.paused) return;
		if (give.raf !== 0) { this.winRef.cancelAnimationFrame(give.raf); give.raf = 0; }
		give.paused = true;
		if (this.heldRaster?.hidden.length) this.takeDownHeldRaster();
	}

	function resumePinchGive(this: InkOverlayPlugin): void {
		const give = this.pinchGive;
		if (!give || !give.paused) return;
		if ((this.pinchPreview || this.canvasOffResetPending) && !this.noteZoomOn()) { this.cancelZoomPreview(); return; }
		give.paused = false;
		give.from = this.pinchScaleNow;
		give.startedAt = performance.now();
		if (Math.abs(give.from - give.to) < 1e-9) { this.finishPinchGive(); return; }
		give.raf = this.winRef.requestAnimationFrame(() => this.pinchGiveStep(give));
	}

	function pinchGiveFrame(this: InkOverlayPlugin, scale: number, give: NonNullable<InkOverlayPlugin["pinchGive"]>): void {
		const ref = this.pinchRefScale ?? this.pinchScaleNow;
		if (!Number.isFinite(ref) || ref <= 0) return;
		give.stepping = true;
		try {
			this.pinch("move", (scale / ref) * (this.pinchRatioBase || 1), give.centroid);
			if (this.pinchRaf !== 0) { this.winRef.cancelAnimationFrame(this.pinchRaf); this.pinchRaf = 0; this.flushPinch(false); }
		} finally { give.stepping = false; }
	}

	function finishPinchGive(this: InkOverlayPlugin): void {
		const give = this.pinchGive;
		if (!give) return;
		if (give.raf !== 0) { this.winRef.cancelAnimationFrame(give.raf); give.raf = 0; }
		this.pinchGive = null;
		if (this.retiring) return;
		const a = this.pinchAnchor, sd = this.view.scrollDOM;
		if (a) { a.scrollLeft += sd.scrollLeft - give.scrollLeft; a.scrollTop += sd.scrollTop - give.scrollTop; }
		this.pinchPending = { next: give.to };
		this.pinchGiveEnding = true;
		try { this.pinch("end", 1, give.centroid); } finally { this.pinchGiveEnding = false; }
	}

 function updatePaperSpacing(this: InkOverlayPlugin):void {
  if(!this.view?.dom?.isConnected)return;
  const layout=this.viewportLayout;
  const zoom=layout?layout.externalScale*this.pinchScaleNow:Number.isFinite(this.paperRestZoom)?this.paperRestZoom:this.cssScale;
  const plan=paperPlan(this.paperFontPx,this.paperOriginLayout,(this.dpr||1)*zoom,this.paperOriginLeft,this.paperRowPx);
  if(!plan)return;
  if(this.writePaperVars(plan)&&this.previewPaperEl&&!this.pinchPreview&&!this.previewPaperSettling)this.rebasePreviewPaper();
  const residual=(phase:number|null,origin:number|null,name:string):number=>{
   if(phase===null||origin===null||!Number.isFinite(origin)||this.paperWritten?.get(name)!==`${phase}px`)return 0;
   const t=((origin%plan.pitch)+plan.pitch)%plan.pitch;
   const d=phase-t;
   return d>plan.pitch/2?d-plan.pitch:d<-plan.pitch/2?d+plan.pitch:d;
  };
  this.paperSnapResidual={x:residual(plan.phaseX,this.paperOriginLeft,"--handwriting-paper-phase-x"),y:residual(plan.phase,this.paperOriginLayout,"--handwriting-paper-phase")};
  if(this.paperPanWritten)this.writePaperPan();
  this.syncGridPaperBox();
  this.syncPageGuideBox();
 }

 function writePaperVars(this: InkOverlayPlugin, plan:PaperPlan):boolean {
  const host=this.view.dom;
  let wrote=false;
  let dropped=false;
  if(this.paperPitchCheckOwed&&!this.pinchPreview){
   this.paperPitchCheckOwed=false;
   const name="--handwriting-paper-pitch",own=this.paperWritten?.get(name);
   if(own&&host.style.getPropertyValue(name)===own&&!host.style.getPropertyPriority(name)
    &&this.winRef.getComputedStyle(this.view.scrollDOM??host).getPropertyValue(name).trim()!==own){
    host.style.removeProperty(name);this.paperWritten?.delete(name);this.paperPitchRefused=own;dropped=true;
   }
  }
  for(const [name,px] of [["--handwriting-paper-pitch",plan.pitch],["--handwriting-paper-rule",plan.rule],["--handwriting-paper-dot",plan.dot],["--handwriting-paper-phase",plan.phase],["--handwriting-paper-phase-x",plan.phaseX]] as const) {
   const rec=this.paperWritten?.get(name);
   if(rec!==undefined&&(host.style.getPropertyValue(name)!==rec||host.style.getPropertyPriority(name))){
    this.paperWritten?.delete(name);if(name==="--handwriting-paper-pitch")dropped=true;
   }
   if(px===null)continue;
   const value=`${px}px`,current=host.style.getPropertyValue(name);
   if(current===value)continue;
   if(current&&(host.style.getPropertyPriority(name)||current!==this.paperWritten?.get(name)))continue;
   const pitch=name==="--handwriting-paper-pitch";
   if(pitch&&!current&&value===this.paperPitchRefused)continue;
   host.style.setProperty(name,value);
   if(pitch&&this.winRef.getComputedStyle(this.view.scrollDOM??host).getPropertyValue(name).trim()!==value){
    host.style.removeProperty(name);this.paperWritten?.delete(name);this.paperPitchRefused=value;continue;
   }
   if(pitch)this.paperPitchRefused=null;
   this.paperWritten?.set(name,value);wrote=true;
  }
  if(dropped)this.writePaperPan();
  return wrote;
 }

 function paperCssChanged(this: InkOverlayPlugin):void {
  this.paperPitchRefused=null;
  this.paperPitchCheckOwed=true;
  if(!this.pinchPreview)this.updatePaperSpacing();
 }

 function clearOwnPaperVars(this: InkOverlayPlugin):void {
  this.regularPage?.layer.remove();
  this.regularPage=undefined;
  const host=this.view?.dom;
  if(host)for(const name of PAPER_PROPERTIES){const own=this.paperWritten?.get(name);if(own&&host.style.getPropertyValue(name)===own&&!host.style.getPropertyPriority(name))host.style.removeProperty(name);}
  this.paperWritten?.clear();
  this.paperPitchRefused=null;this.paperPitchCheckOwed=false;
  const scroller=this.view?.scrollDOM;
  if(scroller?.style){scroller.style.removeProperty("--handwriting-paper-pan-x");scroller.style.removeProperty("--handwriting-paper-pan-y");}
  this.paperPanWritten=null;this.paperRewrapY=0;this.paperColumnDrift=0;this.paperSnapResidual={x:0,y:0};
  this.writeGridBoxPan("");
 }

	function putUpHeldRaster(this: InkOverlayPlugin, clipOnly = false): void {
		if (this.heldRaster) this.takeDownHeldRaster();
		const host = this.view?.dom, scroller = this.view?.scrollDOM, container = this.container, cam = this.lastPaintCam;
		if (!cam || !host?.style || !scroller?.style || scroller.parentElement !== host || !container?.style) return;
		const path = this.filePath();
		if (!path) return;
		const committed = this.committedCanvas, cw = committed?.width ?? 0, ch = committed?.height ?? 0;
		if (!(cw > 0) || !(ch > 0) || !(this.cssWidth > 0) || !(this.cssHeight > 0)) return;
		const pick = this.heldRasterSource(path, cam, this.committedStrokes(this.freeStrokes(path)));
		if (!pick || (clipOnly && !pick.clip)) return;
		if (!bandPlace(container)) return;
		if (this.pinchComposite) this.restorePinchLayers();
		const clip = this.heldRasterClip ?? makeHeldRasterClip();
		this.heldRasterClip = clip;
		const inner = clip.firstElementChild as HTMLElement;
		const top = scroller.offsetTop + scroller.clientTop, left = scroller.offsetLeft + scroller.clientLeft;
		const right = host.clientWidth - (left + scroller.clientWidth), bottom = host.clientHeight - (top + scroller.clientHeight);
		clip.setCssStyles({ top: `${top}px`, left: `${left}px`, right: `${right}px`, bottom: `${bottom}px`, clipPath: "" });
		const h: HeldRaster = {
			src: pick.src, f: pick.f, path, count: pick.count, generation: pick.generation, shownMoves: pick.shownMoves, inner,
			scroll: { x: scroller.scrollLeft, y: scroller.scrollTop },
			offX: pick.offX, offY: pick.offY, rasterScale: this.pinchAnchor?.fromScale ?? Number.NaN, box: "", transform: "", hidden: [],
			penTiles: [], hlTiles: [], hlWrap: null, lastX: 0, lastY: 0,
			cut: pick.clip ? { clip, sides: [top, left, right, bottom], w: this.cssWidth, h: this.cssHeight, in: 0, lay: 0, at: "" } : null,
		};
		const att = this.attachedLayer, groups = att?.live ? this.attachedGroups(path) : [];
		const tiles = att && groups.length > 0 ? att.heldTiles(cam, groups, pick.world, committedFloorFor(this.committedBacking, this.dpr), this.committedBacking ?? 0) : null;
		if (tiles) {
			h.penTiles = tiles.pen;
			h.hlTiles = tiles.hl;
			if (tiles.hl.length > 0) {
				const wrap = this.heldRasterHlWrap ?? makeHeldRasterHlWrap();
				this.heldRasterHlWrap = wrap;
				for (const t of tiles.hl) wrap.appendChild(t.c);
				h.hlWrap = wrap;
			}
		}
		this.placeHeldRasterCanvases(h);
		if (h.src.hl) inner.appendChild(h.src.hl);
		if (h.hlWrap) inner.appendChild(h.hlWrap);
		inner.appendChild(h.src.pen);
		for (const t of h.penTiles) inner.appendChild(t.c);
		this.heldRaster = h;
		const lx = this.inkLayerX(), ly = this.inkLayerY();
		this.writeHeldRaster(Number.isFinite(lx) ? lx : 0, Number.isFinite(ly) ? ly : 0);
		if (this.heldRaster !== h) return;
		host.insertBefore(clip, scroller.nextSibling);
		if (pick.clip) return;
		for (const c of [committed, this.highlightCanvas, ...(tiles && att ? [att.pen, att.hl] : [])]) {
			if (!c?.style) continue;
			h.hidden.push([c, this.pinchHiddenCanvases.get(c) ?? c.style.visibility]);
			c.setCssStyles({ visibility: "hidden" });
		}
	}

	function heldRasterSource(this: InkOverlayPlugin, path: string, cam: RasterCamera, strokes: readonly InkStroke[]):
		{ src: HeldRaster["src"]; f: number; offX: number; offY: number; count: number; generation: number; shownMoves: number; world: BBox; clip: boolean } | null {
		const ext = this.extentRaster;
		if (ext && this.extentHolds(ext, cam, strokes)) {
			const k = cam.zoom * ext.backing;
			const whole = (v: number) => Number.isFinite(v) && Math.abs(v - Math.round(v)) < 1 / 16;
			const mx = (cam.x - ext.cam0.x) * k, my = (cam.y - ext.cam0.y) * k;
			const world = { x: ext.world.x0, y: ext.world.y0, width: ext.world.x1 - ext.world.x0, height: ext.world.y1 - ext.world.y0 };
			if (whole(mx) && whole(my))
				return { src: ext, f: 1, offX: Math.round(mx) - ext.kx, offY: Math.round(my) - ext.ky, count: ext.count, generation: ext.generation, shownMoves: ext.shownMoves, world, clip: false };
			if (!Number.isFinite(mx) || !Number.isFinite(my)) return null;
			return { src: ext, f: 1, offX: mx - ext.kx, offY: my - ext.ky, count: ext.count, generation: ext.generation, shownMoves: ext.shownMoves, world, clip: true };
		}
		const backing = this.committedBacking ?? 0;
		const scaled = (at: { x: number; y: number; zoom: number }, atBacking: number) => {
			const kn = cam.zoom * backing, ko = at.zoom * atBacking, f = kn / ko;
			if (!(kn > 0) || !(ko > 0) || !Number.isFinite(f) || !standInFactorFits(f)) return null;
			const offX = (cam.x - at.x) * kn, offY = (cam.y - at.y) * kn;
			return Number.isFinite(offX) && Number.isFinite(offY) ? { f, offX, offY, ko } : null;
		};
		const st = this.standIn;
		if (st && st.path === path && st.dpr === this.dpr && st.look === inkLookKey() && st.strokes === strokes && strokes.length === st.count &&
			st.generation === inlineInk.generation(path) && st.shownMoves === this.shownMoves && this.cssScale < 1 && !(st.hl && this.highlightPairDeferred) &&
			st.pen.width !== 0 &&
			(st.hl || this.highlightPairDeferred || !strokes.some(s => s.tool === "highlighter"))) {
			const at = scaled(st.at, st.backing);
			if (!at) return null;
			const world = { x: st.at.x, y: st.at.y, width: st.pen.width / at.ko, height: st.pen.height / at.ko };
			return { src: st, f: at.f, offX: at.offX, offY: at.offY, count: st.count, generation: st.generation, shownMoves: st.shownMoves, world, clip: false };
		}
		const anchor = this.pinchAnchor;
		if (!anchor || !(this.pinchScaleNow < anchor.fromScale)) return null;
		let ov = this.overview;
		if ((!ov || !this.overviewHolds(ov, strokes)) && strokes.length && this.pinchPreview &&
			!this.frame.locked && !this.builder && path === this.filePath()) {
			this.armOverviewBuild(cam, strokes, "pull");
			if (this.overviewBuild) this.runOverviewPiece(true);
			ov = this.overview;
		}
		if (!ov || ov.pen.width === 0 || !this.overviewHolds(ov, strokes)) return null;
		const at = scaled(ov.at, ov.backing);
		if (!at) return null;
		const world = { x: ov.at.x, y: ov.at.y, width: ov.pen.width / at.ko, height: ov.pen.height / at.ko };
		return { src: ov, f: at.f, offX: at.offX, offY: at.offY, count: ov.count, generation: ov.generation, shownMoves: this.shownMoves, world, clip: true };
	}

	function placeHeldRasterCanvases(this: InkOverlayPlugin, h: HeldRaster): void {
		const committed = this.committedCanvas, cw = committed.width, ch = committed.height;
		const bw = Number.parseFloat(committed.style.width), bh = Number.parseFloat(committed.style.height);
		const fx = this.cssWidth / cw, fy = this.cssHeight / ch;
		h.box = `${committed.style.width} ${committed.style.height}`;
		h.transform = committed.style.transform;
		for (const c of [h.src.hl, h.src.pen]) {
			if (!c) continue;
			c.setCssStyles({
				position: "absolute", visibility: "", left: `${-h.offX * fx}px`, top: `${-h.offY * fy}px`, pointerEvents: "none",
				width: `${(bw * c.width * h.f) / cw}px`, height: `${(bh * c.height * h.f) / ch}px`, transform: h.transform, transformOrigin: h.transform ? "0 0" : "",
				opacity: c === h.src.hl ? String(HIGHLIGHTER_ALPHA) : "",
			});
		}
		for (const t of [...h.hlTiles, ...h.penTiles]) {
			t.c.setCssStyles({
				position: "absolute", visibility: "", left: `${t.x * fx}px`, top: `${t.y * fy}px`, pointerEvents: "none", opacity: "",
				width: `${(bw * t.c.width) / cw}px`, height: `${(bh * t.c.height) / ch}px`, transform: h.transform, transformOrigin: h.transform ? "0 0" : "",
			});
		}
	}

	function writeHeldRaster(this: InkOverlayPlugin, x: number, y: number): void {
		const h = this.heldRaster;
		if (!h) return;
		if ((h.src.pen !== this.extentRaster?.pen && h.src.pen !== this.standIn?.pen && h.src.pen !== this.overview?.pen) || h.src.pen.width === 0 ||
			inlineInk.generation(h.path) !== h.generation || this.freeStrokes(h.path).length !== h.count ||
			this.shownMoves !== h.shownMoves) { this.takeDownHeldRaster(); return; }
		const committed = this.committedCanvas;
		if (committed.style.transform !== h.transform || `${committed.style.width} ${committed.style.height}` !== h.box) this.placeHeldRasterCanvases(h);
		h.lastX = x;
		h.lastY = y;
		if (!writeHeldTranslate(this, h)) this.takeDownHeldRaster();
	}

	function followHeldScroll(this: InkOverlayPlugin): void {
		const h = this.heldRaster;
		if (h) writeHeldTranslate(this, h);
	}

	function landHeldRaster(this: InkOverlayPlugin, deferred: boolean): void {
		if (deferred || this.pinchPreview) return;
		this.takeDownHeldRaster();
	}

	function takeDownHeldRaster(this: InkOverlayPlugin): void {
		const h = this.heldRaster;
		if (!h) return;
		this.heldRaster = null;
		for (const [c, visibility] of h.hidden) c.style.visibility = visibility;
		this.heldRasterClip?.remove();
		h.src.pen.remove();
		h.src.hl?.remove();
		for (const t of [...h.penTiles, ...h.hlTiles]) t.c.remove();
		h.hlWrap?.remove();
	}

function writeHeldTranslate(o: InkOverlayPlugin, h: HeldRaster): boolean {
	const band = o.container ? bandPlace(o.container) : null, c = h.cut;
	if (!band) return false;
	if (c) {
		const kd = o.cssScale * (o.dpr || 1), lay = o.zoomFormAt(o.pinchScaleNow) ? kd : kd / o.pinchScaleNow;
		const n = c.lay === lay && c.in * kd >= 1 && c.in * kd <= 3 ? c.in : Math.max(1, Math.round((2 * lay) / kd)) / lay;
		c.lay = lay;
		if (n !== c.in && Number.isFinite(n)) {
			c.in = n;
			const [top, left, right, bottom] = c.sides.map(v => `${v + n}px`);
			c.clip.setCssStyles({ top, left, right, bottom });
		}
	}
	const x = band.x - h.scroll.x + h.lastX - (c?.in ?? 0), y = band.y - h.scroll.y + h.lastY - (c?.in ?? 0), t = `translate(${x}px,${y}px)`;
	if (h.inner.style.transform !== t) h.inner.style.transform = t;
	if (!c || c.at === t) return true;
	c.at = t;
	c.clip.setCssStyles({ clipPath: `polygon(evenodd, -1e7px -1e7px, 1e7px -1e7px, 1e7px 1e7px, -1e7px 1e7px, -1e7px -1e7px, ${x}px ${y}px, ${x}px ${y + c.h}px, ${x + c.w}px ${y + c.h}px, ${x + c.w}px ${y}px, ${x}px ${y}px)` });
	return true;
}

function bandPlace(container: HTMLElement): { x: number; y: number } | null {
	const l = Number.parseFloat(container.style.left), t = Number.parseFloat(container.style.top);
	const m = /translate\((-?[\d.e+-]+)px, (-?[\d.e+-]+)px\)/.exec(container.style.transform);
	const x = l + (m ? Number(m[1]) : 0), y = t + (m ? Number(m[2]) : 0);
	return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

function makeHeldRasterClip(): HTMLElement {
	const clip = createDiv({ cls: "handwriting-ink-held" });
	clip.setCssStyles({ position: "absolute", overflow: "hidden", pointerEvents: "none", zIndex: "0" });
	clip.createDiv().setCssStyles({ position: "absolute", left: "0", top: "0" });
	return clip;
}

function makeHeldRasterHlWrap(): HTMLElement {
	const wrap = createDiv({ cls: "handwriting-ink-held-attached-hl" });
	wrap.setCssStyles({ position: "absolute", left: "0", top: "0", pointerEvents: "none", opacity: String(HIGHLIGHTER_ALPHA) });
	return wrap;
}

export function installPaperPinch(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		refreshPinchConstraint,
		reducePinchConstraint,
		hideBlankPinchLayers,
		preparePinchComposite,
		armPinchLayerRestore,
		writePaperPan,
		beginPreviewPaper,
		writeGridBoxPan,
		traceSettlePaper,
		traceSettlePaperFrames,
		watchPaperKind,
		syncGridPaperBox,
		removeGridPaperBox,
		syncRegularPage,
		regularPageWidth,
		regularTextEnd,
		syncPageGuideBox,
		followPageGuideInk,
		writePageGuidePan,
		removePageGuideBox,
		markPageGuidesPreview,
		stopPaperKindWatch,
		clearScrollerPan,
		gridBoxPaperStyle,
		measurePreviewPaperBox,
		movePreviewPaper,
		rebasePreviewPaper,
		previewPaperReadout,
		startPinchGive,
		pinchGiveStep,
		pausePinchGive,
		resumePinchGive,
		pinchGiveFrame,
		finishPinchGive,
		updatePaperSpacing,
		writePaperVars,
		clearOwnPaperVars,
		paperCssChanged,
		putUpHeldRaster,
		heldRasterSource,
		placeHeldRasterCanvases,
		writeHeldRaster,
		followHeldScroll,
		landHeldRaster,
		takeDownHeldRaster,
	});
}
