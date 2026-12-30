import { pageImages } from "../images/NoteImageSelection";
import { imageFrontier } from "../images/NoteImage";
import { Platform } from "obsidian";
import { Direction } from "@codemirror/view";
import { growDocumentAnchorLadder } from "./DocumentAnchor";
import { penSeenThisSession } from "./PenToolsMode";
import { PenSample } from "../input/PointerRouter";
import { Band, bandCovers, bandFor, bandMargin, bandNeedsMove, BandViewport } from "./ScrollBand";
import { ExtentInputs, sameExtentInputs } from "./FrontierCache";
import { frontierWithBlocks } from "../blocks/BlockHits";
import { shiftPlan } from "../ink/DamageLedger";
import { Extent, extentClaim, grownExtent, infiniteCanvasStartX, inkClaimX, leftReserve, onScreenFloorX, ScrollExpansionDemand, SHRINK_SCROLL_IDLE_MS, shrunkAxis, spacerPosition, surfaceExtents, surfaceOriginInScroller, writeFrontier, writeFrontierApplies, ZERO_EXTENT, zoomFrontier } from "./SurfaceExtent";
import { scrollProbeExtent } from "./ScrollProbe";
import { installMethods } from "./InstallMethods";
import { editorScrolled, layerMoved } from "./PageUnderPen";
import { redrawLiveStrip } from "./InkOverlayLayout";
import { weScroll } from "./WhoScrolls";
import { drawLiveTip } from "./InkOverlayPenPath";
import { CAMERA_STILL_BACKING_PX, cameraWithin, inlineInk, instances, type RasterCamera, SCALE_EPSILON, travelledEaseRoom, type InkOverlayPlugin } from "./InkOverlay";

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		syncBand(): "none" | "moved" | "resized";
		carryBakedPan(cam: RasterCamera, strokeCount: number): void;
		slideCommittedPixels(shiftX: number, shiftY: number, backing: number): void;
		carryBandUnderLock(want: Band): "none" | "moved";
		updateExtent(force?: boolean, navigation?: { left: number; top: number }): void;
		shrinkSideways(path: string, ink: Extent, granted: Extent, neededX: number, originLeft: number, scroller: HTMLElement, force: boolean): Extent;
		shrinkWhenScrollIsQuiet(): void;
		bandPlacement(left: number, top: number): { left: string; top: string; transform: string };
		releaseBandMargin(scroller: HTMLElement, spacerRight: number): void;
		measureBandFreeHeight(scroller: HTMLElement, reported: number): number | null;
		holdLeftReserve(path: string, origin: { left: number; top: number }): number;
		dropLeftReserve(): void;
		ensureScrollableAxis(scroller: HTMLElement): void;
		restoreScrollableAxis(): void;
		measureReach(scroller: HTMLElement, required: number): void;
		bandGrowthMayWait?: boolean;
		bandScale?: number;
	}
}

	const pastLeft = new WeakMap<object, number>();
	const leftPlace = new WeakMap<object, { reach: number; font: number; scale: number; width: number; height: number; column: number; pane: number }>();
	function inkPastLeft(o: InkOverlayPlugin, ease: object, shows: number, v: BandViewport): number {
		const kept = pastLeft.get(ease);
		if (kept !== undefined) return kept;
		const path = o.view.textDirection === Direction.LTR ? o.filePath() : null;
		const reach = path ? pageImages(o, inlineInk).reduce((most, image) => Math.max(most, -image.x), o.inkReach(path).left) : 0;
		let past = 0;
		if (reach > 0) {
			let at = leftPlace.get(ease);
			if (!at || at.reach !== reach || at.font !== o.fontZoom || at.scale !== o.cssScale || at.width !== v.clientWidth || at.height !== v.clientHeight) {
				at = { reach, font: o.fontZoom, scale: o.cssScale, width: v.clientWidth, height: v.clientHeight, column: o.columnLeft(), pane: o.view.scrollDOM.getBoundingClientRect().left };
				leftPlace.set(ease, at);
			}
			past = Math.max(0, Math.ceil(reach * o.fontZoom - (at.column + o.viewportPan.x - at.pane) / o.cssScale));
		}
		const to = v.scrollLeft - Math.min(shows, past), band = o.band;
		if (o.canvasMode && (past === 0 || (bandFor(v).left <= to && ((band && band.left <= to) || (bandNeedsMove(band, v) && !o.bandGrowthMayWait))))) return 0;
		pastLeft.set(ease, past);
		return past;
	}

	function syncBand(this: InkOverlayPlugin): "none" | "moved" | "resized" {
		if (!this.container) return "none";
		const scroller = this.view.scrollDOM;
		const read = this.cssScale, whole = read > 1 - SCALE_EPSILON;
		if (whole || !this.band) this.bandScale = undefined;
		if (!whole && read > 0 && this.scaleGeometryValid !== false && !(Math.abs(read / (this.bandScale ?? NaN) - 1) <= SCALE_EPSILON)) this.bandScale = read;
		const viewport: BandViewport = {
			scrollLeft: scroller.scrollLeft,
			scrollTop: scroller.scrollTop,
			clientWidth: scroller.clientWidth,
			clientHeight: scroller.clientHeight,
			scrollWidth: this.bandFreeScrollWidth ?? scroller.scrollWidth,
			scrollHeight: scroller.scrollHeight,
			scale: whole ? Math.max(read, 1) : this.bandScale ?? read,
			pinch: this.pinchScaleNow,
		};
		const bounce = this.bounceState;
		if (!bounce || (!bounce.fromX && !bounce.fromY) || !(this.cssScale > 0)) this.bandEase = null;
		else if (this.bandEase?.bounce !== bounce) this.bandEase = {
			bounce, x: Math.sign(bounce.fromX) * Math.ceil(Math.abs(bounce.fromX) / this.cssScale), y: Math.sign(bounce.fromY) * Math.ceil(Math.abs(bounce.fromY) / this.cssScale),
		};
		const ease = this.bandEase, room = ease && (ease.x < 0 || ease.y < 0) ? travelledEaseRoom(viewport) : null;
		if (ease && ease.x > 0) { const e = Math.min(ease.x, Math.max(viewport.scrollLeft, inkPastLeft(this, bounce!, ease.x, viewport))); viewport.scrollLeft -= e; viewport.clientWidth += e; }
		else if (ease && ease.x < 0 && room) viewport.clientWidth += Math.min(-ease.x, room.x);
		if (ease && ease.y > 0) { const e = Math.min(ease.y, viewport.scrollTop); viewport.scrollTop -= e; viewport.clientHeight += e; }
		else if (ease && ease.y < 0 && room) viewport.clientHeight += Math.min(-ease.y, room.y);
		if (this.frame.locked) {
			const band = this.band;
			if (!band || bandCovers(band, viewport)) { this.bandSyncDeferred = true; return "none"; }
			const want = bandFor(viewport);
			if (want.width === band.width && want.height === band.height) return this.carryBandUnderLock(want);
			if (band.width < viewport.clientWidth || band.height < viewport.clientHeight) { this.bandSyncDeferred = true; return "none"; }
			const over = (at: number, size: number, scroll: number, client: number, range: number): number => Math.max(scroll + client - size, Math.min(at, scroll, range - size));
			const went = this.carryBandUnderLock({
				left: over(want.left, band.width, viewport.scrollLeft, viewport.clientWidth, viewport.scrollWidth), width: band.width,
				top: over(want.top, band.height, viewport.scrollTop, viewport.clientHeight, viewport.scrollHeight), height: band.height,
			});
			this.bandSyncDeferred = true;
			return went;
		}
		this.bandSyncDeferred = false;
		const old = this.band;
		if (this.bandFreeScrollWidth === null && old && old.left === 0 && old.width === viewport.scrollWidth &&
			viewport.clientWidth > 0 && viewport.clientWidth < old.width && viewport.scrollLeft === 0 &&
			!bounce && !this.canvasMode && !this.canvasOffResetPending && !this.viewportLayout && !this.pinchPreview &&
			this.pinchScaleNow === 1 && this.cssScale === 1 && this.fontZoom === 1 && !this.commitDepth &&
			(!this.spacer || this.spacer.offsetLeft + this.spacer.offsetWidth <= viewport.clientWidth) && !this.leftReserveHeld && !this.bandMarginReleasePending && !this.bandGrowthMayWait &&
			this.lastPath && this.lastPath === this.filePath() && inlineInk.isLoaded(this.lastPath) &&
			!inlineInk.hasInk(this.lastPath) && inlineInk.pageIdOf(this.lastPath) === null &&
			surfaceExtents.get(this.lastPath).x === 0 && this.container.style.left === "0px" &&
			!this.container.style.getPropertyPriority("left") && this.winRef.getComputedStyle(scroller).direction === "ltr") {
			const box = this.container, win = this.winRef;
			const origin = scroller.getBoundingClientRect().left + scroller.clientLeft;
			const matches = (x: number): boolean => {
				const rect = box.getBoundingClientRect(), css = win.getComputedStyle(box);
				const font = win.getComputedStyle(this.view.contentDOM).fontSize;
				return this.refFontPx > 0 && Number.isFinite(this.refFontPx) && this.scaleGeometryValid === true && font.endsWith("px") &&
					Number.parseFloat(font) === this.refFontPx && box.offsetWidth === old.width &&
					rect.width === old.width && old.height > 0 && box.offsetHeight === old.height && rect.height === old.height &&
					rect.left === origin + x && rect.right === origin + x + old.width &&
					css.position === "absolute" && css.left === x + "px" && css.overflowX === "hidden" &&
					css.transitionDuration === "0s" && css.transitionDelay === "0s" &&
					css.animationName === "none" && typeof box.getAnimations === "function" && box.getAnimations().length === 0;
			};
			if (matches(0)) {
				const left = box.style.left, x = viewport.clientWidth - old.width;
				try {
					box.style.left = x + "px";
					if (matches(x) && scroller.clientWidth === viewport.clientWidth && scroller.scrollLeft === 0)
						viewport.scrollWidth = scroller.scrollWidth;
				} finally {
					box.style.left = left;
				}
			}
		}
		this.bandFreeScrollWidth = null;
		const freeHeight = this.measureBandFreeHeight(scroller, viewport.scrollHeight);
		if (freeHeight !== null) {
			viewport.scrollHeight = freeHeight;
			if (viewport.scrollTop > freeHeight - viewport.clientHeight) viewport.scrollTop = Math.max(0, freeHeight - viewport.clientHeight);
		} else if (this.bandGrowthMayWait && this.band && sidewaysMarginCanWait(this.band, viewport)) return "none";
		else {
			this.bandGrowthMayWait = false;
			if (!bandNeedsMove(this.band, viewport)) return "none";
		}
		const band = bandFor(viewport);
		const resized = this.band === null || this.band.width !== band.width || this.band.height !== band.height;
		const last = this.lastPaintCam;
		if (!resized && last && restCarryRedraws(this)) {
			this.damage.addAll();
			if ((this.commitDepth || 0) > 0) this.commitRepaintOwed = true;
		} else if (!resized && last) {
			const held = this.camera.snapshot, path = this.filePath();
			if (cameraWithin(last.x, last.y, last.zoom, held.x, held.y, held.zoom, this.committedBacking ?? 0, CAMERA_STILL_BACKING_PX)
				&& this.paintedStrokeCount === (path ? this.freeStrokes(path).length : 0)) {
				if (this.carryBandUnderLock(band) === "moved") {
					this.bandCarriedThisFrame = true;
					return "moved";
				}
				this.bandSyncDeferred = false;
			}
		}
		this.band = band;
		this.container.setCssStyles({
			...this.bandPlacement(band.left, band.top),
			width: `${band.width}px`,
			height: `${band.height}px`,
		});
		this.router?.refreshRect();
		return resized ? "resized" : "moved";
	}

	function sidewaysMarginCanWait(current: Band, v: BandViewport): boolean {
		const want = bandFor(v), margin = bandMargin(v.clientHeight, v.scale, v.pinch);
		if (current.width !== v.clientWidth || want.height !== current.height || want.width !== current.width + 2 * margin) return false;
		return bandCovers(current, v);
	}


	function carryBakedPan(this: InkOverlayPlugin, cam: RasterCamera, strokeCount: number): void {
		const last = this.lastPaintCam, backing = this.committedBacking ?? 0;
		if (!last || last.zoom !== cam.zoom || !(cam.zoom > 0) || !(backing > 0) || !Number.isFinite(backing)) return;
		if (this.paintedStrokeCount !== strokeCount) return;
		const moveX = (last.x - cam.x) * cam.zoom * backing, moveY = (last.y - cam.y) * cam.zoom * backing;
		const bar = CAMERA_STILL_BACKING_PX;
		if (Math.abs(moveX - Math.round(moveX)) >= bar || Math.abs(moveY - Math.round(moveY)) >= bar) return;
		const shiftX = Math.round(moveX) / backing, shiftY = Math.round(moveY) / backing;
		if (shiftX === 0 && shiftY === 0) return;
		const dx = -shiftX / cam.zoom, dy = -shiftY / cam.zoom;
		const at = { x: last.x + dx, y: last.y + dy, zoom: cam.zoom };
		const plan = shiftPlan(dx, dy, cam.zoom, at.x, at.y, this.cssWidth, this.cssHeight);
		if (plan === null) return;
		if (restCarryRedraws(this)) { this.damage.addAll(); return; }
		this.slideCommittedPixels(plan.shiftX, plan.shiftY, backing);
		this.lastPaintCam = at;
		for (const rect of plan.exposed) this.damage.addRect(rect);
	}

	function restCarryRedraws(overlay: InkOverlayPlugin): boolean {
		return overlay.canvasMode && Platform.isIosApp && Platform.isTablet;
	}

	function slideCommittedPixels(this: InkOverlayPlugin, shiftX: number, shiftY: number, backing: number): void {
		for (const [ctx, canvas] of [[this.committedCtx, this.committedCanvas], [this.highlightCtx, this.highlightCanvas]] as const) {
			if (canvas === this.highlightCanvas && this.highlightPairDeferred) continue;
			ctx.save();
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.globalCompositeOperation = "copy";
			ctx.drawImage(canvas, Math.round(shiftX * backing), Math.round(shiftY * backing));
			ctx.restore();
		}
	}

	function carryBandUnderLock(this: InkOverlayPlugin, want: Band): "none" | "moved" {
		const current = this.band!, container = this.container;
		if (!container) return "none";
		const backing = this.committedBacking ?? this.backingNow();
		if (!(backing > 0) || !Number.isFinite(backing)) { this.bandSyncDeferred = true; return "none"; }
		const dx = Math.round((want.left - current.left) * backing) / backing;
		const dy = Math.round((want.top - current.top) * backing) / backing;
		if (dx === 0 && dy === 0) { this.bandSyncDeferred = true; return "none"; }
		const cam = this.camera.snapshot;
		const f = Number.isFinite(this.fontZoom) && this.fontZoom > 0 ? this.fontZoom : 1;
		const camX = cam.x + dx / f, camY = cam.y + dy / f;
		const plan = shiftPlan(dx / f, dy / f, cam.zoom, camX, camY, this.cssWidth, this.cssHeight) ?? (this.frame.locked
			? { shiftX: -dx / f * cam.zoom, shiftY: -dy / f * cam.zoom, exposed: [{ x: camX, y: camY, width: this.cssWidth / cam.zoom, height: this.cssHeight / cam.zoom }] } : null);
		if (plan === null) { this.bandSyncDeferred = true; return "none"; }
		this.band = { left: current.left + dx, top: current.top + dy, width: current.width, height: current.height };
		container.setCssStyles(this.bandPlacement(this.band.left, this.band.top));
		this.camera.setState(camX, camY, cam.zoom);
		this.slideCommittedPixels(plan.shiftX, plan.shiftY, backing);
		this.wet.carry(plan.shiftX, plan.shiftY);
		if (!this.highlightPairDeferred) this.highlightWet.carry(plan.shiftX, plan.shiftY);
		this.tail.carry(plan.shiftX, plan.shiftY);
		if (this.builder) {
			redrawLiveStrip(this, { x: plan.shiftX, y: plan.shiftY });
			if (!this.snapSealed && !this.pageContact?.ended) drawLiveTip(this, null);
		}
		const carried = (s: PenSample): PenSample => ({ ...s, x: s.x + plan.shiftX, y: s.y + plan.shiftY });
		this.predReal = this.predReal.map(carried);
		this.predLastTail = this.predLastTail.map(carried);
		const base = this.lastPaintCam ?? cam;
		this.lastPaintCam = { x: base.x + dx / f, y: base.y + dy / f, zoom: cam.zoom };
		for (const rect of plan.exposed) this.damage.addRect(rect);
		layerMoved(this);
		const page = this.pageContact;
		if (this.builder && page) {
			page.left -= dx; page.right -= dx; page.top -= dy;
			const landed = page.landed ??= { layer: current.top, bottom: page.bottom };
			const longer = Math.max(0, editorScrolled(this)), went = this.band.top - landed.layer;
			page.bottom = landed.bottom - longer - Math.min(0, went - longer);
		}
		this.bandSyncDeferred = false;
		return "moved";
	}

	function updateExtent(this: InkOverlayPlugin, force = false, navigation?: { left: number; top: number }): void {
		if (this.deferPinchRaster()) return;
		if (!this.container || this.frame.locked || this.view?.dom?.isConnected === false) return;
		extentPass.call(this, force, navigation);
		this.followPageGuideInk();
	}

	function extentPass(this: InkOverlayPlugin, force: boolean, navigation?: { left: number; top: number }): void {
		const path = this.filePath();
		if (!path) return;
		const cam = this.camera.snapshot;
		const writtenOn = inlineInk.hasInk(path) || penSeenThisSession();
		const scroller = this.view.scrollDOM;
		const expansion = this.scrollExpansion ?? (this.canvasMode ? (this.scrollExpansion = new ScrollExpansionDemand()) : null);
		const scrollRevision = expansion?.sample(path, this.canvasMode, scroller.scrollLeft, scroller.scrollTop) ?? 0;
		const inputs: ExtentInputs = {
			scrollRevision,
			granted: surfaceExtents.get(path),
			path,
			frontier: (() => { const f = frontierWithBlocks(imageFrontier(this.inkReach(path).frontier, pageImages(this, inlineInk)), this.view, this.fontZoom, this.canvasMode); this.pageInkX = f.x; return f; })(),
			writtenOn,
			camX: cam.x,
			camY: cam.y,
			camZoom: cam.zoom,
			fontZoom: this.fontZoom,
			pinchScale: this.pinchScaleNow,
			cssScale: this.cssScale,
			cssWidth: this.cssWidth,
			cssHeight: this.cssHeight,
		};
		const opening = this.inkOpening?.shown !== undefined && scroller.clientHeight > 0 ? this.inkOpening : null;
		if (!force && !opening?.fileInk && sameExtentInputs(this.lastExtentInputs, inputs)) return;
		this.lastExtentInputs = inputs;
		growDocumentAnchorLadder(this.view, scroller.scrollHeight);
		const contentRect = this.view.contentDOM.getBoundingClientRect();
		const preRect = scroller.getBoundingClientRect();
		const origin = surfaceOriginInScroller({
			contentLeftVisual: this.columnLeft(),
			documentTopVisual: this.documentTopUnpanned(),
			scrollRectLeft: preRect.left,
			scrollRectTop: preRect.top,
			scrollLeft: scroller.scrollLeft,
			scrollTop: scroller.scrollTop,
			scale: this.cssScale,
		});
		const reserveDelta = this.holdLeftReserve(path, origin);
		this.capturePaperOrigin(origin.top, origin.left);
		const ink = inputs.frontier;
		const contentBottom = (contentRect.bottom - this.panY() - preRect.top) / this.cssScale + scroller.scrollTop;
		const zoom = this.viewportLayout ? ZERO_EXTENT : zoomFrontier({
			clientWidth: scroller.clientWidth,
			clientHeight: scroller.clientHeight,
			contentBottom,
			origin,
			pinchScale: this.pinchScaleNow,
			fontZoom: this.fontZoom,
		});
		const rest = this.canvasMode || inputs.pinchScale === 1 ? null : this.viewportLayout;
		const textEnd = rest ? Math.max(rest.height, origin.top + this.regularTextEnd()) : contentBottom;
		let roomFrom = textEnd;
		if (opening && !opening.counted) {
			const beside = [...instances].some((p) => p !== this && p.container && p.filePath() === path &&
				(opening.shown ? p.inkOpening?.counted : p.inkOpening?.shown));
			const file = Math.min(ink.y, opening.fileInk ?? 0);
			opening.counted = file > 0 && (beside || file > opening.written.y + 1);
			if (opening.counted && !beside && !this.canvasMode) roomFrom = Math.max(textEnd, origin.top + file * this.fontZoom);
		}
		const written = (opening || !inlineInk.isLoaded(path)) && this.inkOpening?.written;
		if (written) written.y = Math.max(written.y, ink.y);
		if (opening) { opening.shown = true; opening.fileInk = 0; }
		const write = writeFrontierApplies(rest ? { writtenOn, pinchScale: 1 } : inputs)
			? writeFrontier({
					clientHeight: !rest && inputs.pinchScale < 1 ? scroller.clientHeight : (this.viewportLayout?.height ?? scroller.clientHeight),
					contentBottom: roomFrom,
					origin,
					fontZoom: this.fontZoom,
				})
			: ZERO_EXTENT;
		const scroll = this.canvasMode && expansion ? expansion.reserve({
			left: scroller.scrollLeft, top: scroller.scrollTop,
			nativeWidth: scroller.clientWidth, nativeHeight: scroller.clientHeight,
			width: scroller.clientWidth,
			height: scroller.clientHeight,
			edgeX: scroller.scrollWidth, edgeY: scroller.scrollHeight,
			origin, fontZoom: this.fontZoom, pinchScale: this.pinchScaleNow,
		}, navigation) : ZERO_EXTENT;
		const claimX = (frontierX: number): number => inkClaimX({
			frontierX,
			originLeft: origin.left,
			clientWidth: scroller.clientWidth,
			fontZoom: this.fontZoom,
			infiniteCanvas: this.canvasMode,
		});
		let inkX = claimX(ink.x);
		let claim = extentClaim({ ink, inkX, zoom, writeRoom: write, scroll, infiniteCanvas: this.canvasMode });
		if (this.canvasMode) surfaceExtents.measureDrawnInk(path, null);
		else {
			const room = grownExtent(surfaceExtents.get(path), claim.needed), panes = [this];
			for (const p of instances) if (p !== this && p.filePath() === path) panes.push(p);
			surfaceExtents.measureDrawnInk(path, { x: Math.max(room.x, (scroller.clientWidth - origin.left) / this.fontZoom), y: room.y },
				(s) => {
					let x = -Infinity, y = -Infinity;
					for (const p of panes) {
						const anchors = p.lineAnchors;
						x = Math.max(x, anchors.follow.offsetOf(s.id)?.dx ?? 0);
						y = Math.max(y, anchors.dyOf(s));
					}
					return { x, y };
				});
			const kept = heldInkReach.call(this, path, ink);
			if (kept !== ink) {
				inkX = claimX(kept.x);
				claim = extentClaim({ ink: kept, inkX, zoom, writeRoom: write, scroll, infiniteCanvas: false });
			}
		}
		const grown = surfaceExtents.grow(path, claim.needed, claim.reach);
		const granted = this.shrinkSideways(path, ink, grown, Math.max(inkX, zoom.x), origin.left, scroller, force);
		if (!this.spacer && granted.x === 0 && granted.y === 0 && !(this.leftReserveHeld > 0)) {
			if (this.bandMarginReleasePending && !this.canvasMode) { this.bandMarginReleasePending = false; this.releaseBandMargin(scroller, 0); }
			return;
		}
		if (!this.spacer) {
			if (this.winRef.getComputedStyle(scroller).position === "static") {
				scroller.setCssStyles({ position: "relative" });
				this.scrollPositionPatched = true;
			}
			this.spacer = scroller.createDiv({ cls: "handwriting-surface-extent" });
			this.spacer.setCssStyles({
				position: "absolute",
				width: "1px",
				height: "1px",
				visibility: "hidden",
				pointerEvents: "none",
			});
			scrollProbeExtent("spacer created");
		}
		const atGrant = spacerPosition(origin, {
			x: granted.x * this.fontZoom,
			y: granted.y * this.fontZoom,
		});
		const pos = this.leftReserveHeld > 0
			? { left: Math.max(atGrant.left, Math.ceil(this.leftReserveHeld + Math.max(scroller.clientWidth, scroller.offsetWidth || 0)) - 1), top: atGrant.top }
			: atGrant;
		expansion?.applied(pos.left + 1, pos.top + 1);
		let moved = false;
		if (pos.left !== this.spacerLeft) {
			this.spacerLeft = pos.left;
			this.spacer.setCssStyles({ left: `${pos.left}px` });
			moved = true;
		}
		if (pos.top !== this.spacerTop) {
			this.spacerTop = pos.top;
			this.spacer.setCssStyles({ top: `${pos.top}px` });
			moved = true;
		}
		if (moved) scrollProbeExtent(`spacer -> (${pos.left},${pos.top})`);
		if (reserveDelta !== 0) {
			weScroll(scroller);
			scroller.scrollLeft = Math.max(0, scroller.scrollLeft + reserveDelta);
			expansion?.rebase(scroller.scrollLeft, scroller.scrollTop, true);
			scrollProbeExtent(`left reserve ${this.leftReserveHeld} (moved ${reserveDelta})`);
		}
		if (moved) { this.syncGridPaperBox(); this.syncPageGuideBox(); }
		const shrinks = surfaceExtents.shrinkCount(path), shrinksSeen = this.shrinksSeen.get(path);
		this.shrinksSeen.set(path, shrinks);
		const releaseAfterCommit = this.bandMarginReleasePending;
		this.bandMarginReleasePending = false;
		if ((shrinksSeen !== undefined && shrinks !== shrinksSeen) || releaseAfterCommit) this.releaseBandMargin(scroller, pos.left + 1);
		growDocumentAnchorLadder(this.view, pos.top);
		scroller.classList.toggle("handwriting-hscroll", granted.x > 0 || this.leftReserveHeld > 0);
		this.ensureScrollableAxis(scroller);
		if (moved || !this.lastReach) this.measureReach(scroller, pos.left + 1);
	}

	function heldInkReach(this: InkOverlayPlugin, path: string, ink: Extent): Extent {
		const held = surfaceExtents.heldInk(path);
		if (!held) return ink;
		const follow = this.lineAnchors.follow;
		const members = follow.memberMap.size === 0 ? null : this.lineAnchors.freeFor(path, inlineInk.strokes(path)).members;
		const strokes = this.frontierCache.held(path, this.freeStrokes(path), members, (id) => follow.groupOffset(id), held);
		return imageFrontier(strokes, pageImages(this, inlineInk));
	}

	function shrinkSideways(this: InkOverlayPlugin, path: string, ink: Extent, granted: Extent, neededX: number, originLeft: number, scroller: HTMLElement, force: boolean): Extent {
		const seen = this.extentFrontierSeen.get(path);
		if (seen !== undefined && ink.x < seen) surfaceExtents.oweShrinkX(path);
		this.extentFrontierSeen.set(path, ink.x);
		this.sidewaysView = { path, scrollLeft: scroller.scrollLeft, clientWidth: scroller.clientWidth, originLeft, fontZoom: this.fontZoom };
		this.canvasOffScrollSampled?.();
		const due = surfaceExtents.shrinkDue(path);
		if (due === undefined) return granted;
		const clearing = surfaceExtents.shrinkIsClear(path);
		if (this.canvasMode && !clearing) {
			surfaceExtents.settleShrinkX(path);
			return granted;
		}
		for (const p of instances) if ((p === this || p.filePath() === path) && (p.canvasOffKeepOwed?.() || p.canvasOffScrollStale?.())) return granted;
		if (this.shrinkStepped.get(path) === due && !force) return granted;
		this.shrinkStepped.set(path, due);
		let floor = 0;
		for (const p of instances) {
			const view = p.sidewaysView;
			if (view && view.path === path) floor = Math.max(floor, onScreenFloorX(view));
		}
		const need = this.canvasMode
			? Math.max(neededX, infiniteCanvasStartX({ clientWidth: scroller.clientWidth, originLeft, fontZoom: this.fontZoom }))
			: neededX;
		const shrunk = shrunkAxis(granted.x, need, floor);
		if (shrunk.complete) surfaceExtents.settleShrinkX(path);
		if (shrunk.value === granted.x) return granted;
		scrollProbeExtent(`x grant ${granted.x} -> ${shrunk.value}${shrunk.complete ? "" : " (held by a view)"}`);
		const next = surfaceExtents.shrinkX(path, shrunk.value);
		for (const p of instances) if (p !== this && p.filePath() === path) p.scheduleRepaint("extent-shrink");
		return next;
	}

	function shrinkWhenScrollIsQuiet(this: InkOverlayPlugin): void {
		if (this.shrinkIdleTimer !== null) this.winRef.clearTimeout(this.shrinkIdleTimer);
		this.shrinkIdleTimer = this.winRef.setTimeout(() => {
			this.shrinkIdleTimer = null;
			const path = this.filePath();
			if (this.view?.dom?.isConnected && path && surfaceExtents.owesShrinkX(path)) this.updateExtent(true);
		}, SHRINK_SCROLL_IDLE_MS);
	}

	function bandPlacement(this: InkOverlayPlugin, left: number, top: number): { left: string; top: string; transform: string } {
		const l = Math.floor(left), t = Math.floor(top);
		return { left: `${l}px`, top: `${t}px`, transform: `translate(${left - l}px, ${top - t}px)` };
	}

	function releaseBandMargin(this: InkOverlayPlugin, scroller: HTMLElement, spacerRight: number): void {
		const band = this.band, container = this.container;
		if (!band || !container || band.left + band.width <= Math.max(scroller.clientWidth, spacerRight)) return;
		if (Math.max(scroller.clientWidth, spacerRight) < scroller.scrollLeft + scroller.clientWidth) return;
		container.setCssStyles(this.bandPlacement(spacerRight - band.width, band.top));
		const free = scroller.scrollWidth;
		container.setCssStyles(this.bandPlacement(band.left, band.top));
		this.bandFreeScrollWidth = free;
		scrollProbeExtent(`band margin released: range without the band ${free}`);
		this.scheduleRepaint("extent-shrink");
	}

	function measureBandFreeHeight(this: InkOverlayPlugin, scroller: HTMLElement, reported: number): number | null {
		const contentHeight = this.view.contentHeight;
		const seen = this.bandContentHeight;
		this.bandContentHeight = contentHeight;
		const commit = this.bandMarginReleasePending && !this.spacer && !this.canvasMode;
		if (typeof seen !== "number" || !(contentHeight < seen || commit)) return null;
		const band = this.band, container = this.container;
		if (!band || !container || band.top + band.height < reported - 1) return null;
		container.setCssStyles(this.bandPlacement(band.left, 1 - band.height));
		const free = scroller.scrollHeight;
		container.setCssStyles(this.bandPlacement(band.left, band.top));
		scrollProbeExtent(`band bottom released: height without the band ${free}`);
		return free < band.top + band.height ? free : null;
	}

	function holdLeftReserve(this: InkOverlayPlugin, path: string, origin: { left: number; top: number }): number {
		const sizer = this.panSizer();
		const reach = this.inkReach(path).left;
		const held = this.leftReserveHeld > 0 ? this.leftReserveHeld : 0;
		const want = sizer ? leftReserve({ reachNote: reach, naturalMargin: origin.left - held, fontZoom: this.fontZoom }) : 0;
		const delta = want - held;
		if (delta === 0) return 0;
		if (sizer) {
			if (want > 0) sizer.style.setProperty("translate", `${want}px`);
			else if (sizer.style.getPropertyValue("translate") === `${held}px`) sizer.style.removeProperty("translate");
		}
		this.leftReserveHeld = want;
		origin.left += delta;
		const layout = this.viewportLayout;
		if (layout && layout.columnLocal !== null) {
			layout.columnLocal += delta;
			layout.columnReserve = want;
		}
		return delta;
	}

	function dropLeftReserve(this: InkOverlayPlugin): void {
		const held = this.leftReserveHeld;
		if (!(held > 0)) return;
		this.leftReserveHeld = 0;
		const sizer = this.panSizer();
		if (sizer && sizer.style.getPropertyValue("translate") === `${held}px`) sizer.style.removeProperty("translate");
		const scroller = this.view.scrollDOM;
		weScroll(scroller);
		scroller.scrollLeft = Math.max(0, scroller.scrollLeft - held);
	}

	function ensureScrollableAxis(this: InkOverlayPlugin, scroller: HTMLElement): void {
		if (this.axisChecked || this.axisGuard.patched) return;
		const overflowX = this.winRef.getComputedStyle(scroller).overflowX;
		this.axisGuard.assert(scroller, overflowX);
		if (this.axisGuard.patched) {
			this.axisChecked = true;
			scrollProbeExtent(`axis guard: overflow-x "${overflowX}" -> auto`);
		}
	}

	function restoreScrollableAxis(this: InkOverlayPlugin): void {
		this.axisGuard.restore(this.view.scrollDOM);
	}

	function measureReach(this: InkOverlayPlugin, scroller: HTMLElement, required: number): void {
		this.lastReach = {
			required,
			scrollWidth: scroller.scrollWidth,
			clientWidth: scroller.clientWidth,
			overflowX: this.winRef.getComputedStyle(scroller).overflowX,
			patched: this.axisGuard.patched,
		};
	}

export function installBand(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		syncBand,
		carryBakedPan,
		slideCommittedPixels,
		carryBandUnderLock,
		updateExtent,
		shrinkSideways,
		shrinkWhenScrollIsQuiet,
		bandPlacement,
		releaseBandMargin,
		measureBandFreeHeight,
		holdLeftReserve,
		dropLeftReserve,
		ensureScrollableAxis,
		restoreScrollableAxis,
		measureReach,
	});
}
