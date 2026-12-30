import { paintPageImages } from "../images/NoteImageTransform";
import { Platform } from "obsidian";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { paintPurgeSentinel, purgeDetected, purgeProbeArmed, purgeProbeDue, readPurgeSentinel } from "../ink/PurgeSentinel";
import { BBox, InkStroke, InkTool } from "../ink/Stroke";
import { strokesIn } from "../ink/StrokeIndex";
import { drawCommitted, drawRegion } from "../ink/StrokeRenderer";
import { scrollProbeRepaint } from "./ScrollProbe";
import { installMethods } from "./InstallMethods";
import { inkCamera } from "./PageUnderPen";
import { heldTagsStale, paintHeldTags, refreshHeldTags, staleTagsOnPaint } from "./AttachDecoration";
import { inlineInk } from "./InkOverlayRegistry";
import { committedFloorFor, committedRepaintPlan, type InkOverlayPlugin } from "./InkOverlay";
import { EXTENT_SCROLL_QUIET_MS } from "./InkOverlayConstants";

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		committedCtxFor(tool: InkTool): CanvasRenderingContext2D;
		paintCommittedWork(cam: { x: number; y: number; zoom: number }, work: "all" | BBox[], strokes: readonly InkStroke[]): boolean;
		armOverviewWhenNoExtent(cam: { x: number; y: number; zoom: number }, strokes: readonly InkStroke[], ext: NonNullable<InkOverlayPlugin["extentRaster"]> | null): void;
		repaint(): void;
		wholePaints?: number;
		wastedWholePaints?: number;
		standInCopies?: number;
		wholePaintSite?: string | null;
		lastWholePaint?: { x: number; y: number; zoom: number; backing: number } | null;
		wasteSites?: string[];
		rebuildIndex(strokes: readonly InkStroke[], why: "lazy" | "idle"): void;
		scheduleIndexIdle(): void;
		indexIdle?: number | null;
		indexRebuilds?: { lazy: number; idle: number };
		paintMoving?: boolean;
		lastMovingPaintAt?: number;
		cullWalks?: number;
		landedDrawn?: boolean;
	}
}

	function countWholePaint(o: InkOverlayPlugin, cam: { x: number; y: number; zoom: number }): void {
		const backing = o.committedBacking ?? 0, last = o.lastWholePaint;
		o.wholePaints = (o.wholePaints ?? 0) + 1;
		if (last && last.x === cam.x && last.y === cam.y && last.zoom === cam.zoom && last.backing === backing) {
			o.wastedWholePaints = (o.wastedWholePaints ?? 0) + 1;
			const sites = o.wasteSites ?? (o.wasteSites = []);
			sites.push(o.wholePaintSite ?? "unnamed");
			if (sites.length > 8) sites.shift();
		}
		o.lastWholePaint = { x: cam.x, y: cam.y, zoom: cam.zoom, backing };
	}


	function committedCtxFor(this: InkOverlayPlugin, tool: InkTool): CanvasRenderingContext2D {
		return tool === "highlighter" ? this.highlightCtx : this.committedCtx;
	}

	function armOverviewWhenNoExtent(this: InkOverlayPlugin, cam: { x: number; y: number; zoom: number }, strokes: readonly InkStroke[], ext: NonNullable<InkOverlayPlugin["extentRaster"]> | null): void {
		if (!ext && !this.extentBuild) this.armOverviewBuild(cam, strokes);
	}

	function paintCommittedWork(this: InkOverlayPlugin, cam: { x: number; y: number; zoom: number }, work: "all" | BBox[], strokes: readonly InkStroke[]): boolean {
		const markPath = this.selection.isEmpty ? this.filePath() : null;
		if (markPath) staleTagsOnPaint(this, inlineInk.attachments(markPath), inlineInk.strokes(markPath), inlineInk.generation(markPath));
		const tagPath = heldTagsStale(this) ? this.filePath() : null;
		if (tagPath) work = refreshHeldTags(this, inlineInk.attachments(tagPath), inlineInk.strokes(tagPath), inlineInk.generation(tagPath), cam.zoom, work);
		const probeArmed = purgeProbeArmed(Platform.isMobileApp, diagnosticsEnabled());
		const floor = committedFloorFor(this.committedBacking, this.dpr);
		const mayBuild = this.extentMayBuild;
		this.extentMayBuild = false;
		const armAsked = this.extentArmAsked;
		if (mayBuild) this.extentArmAsked = false;
		if (armAsked && work !== "all" && mayBuild && !this.usableExtent(cam, strokes)) this.armExtentBuild(cam, strokes, floor);
		if (work === "all") {
			const marked = this.standIn;
			let mark = marked?.mark ?? null;
			if (this.highlightPairDeferred && strokes.some(stroke => stroke.tool === "highlighter")) this.allocateHighlightPair();
			this.markCommittedPaint("highlighter");
			this.markCommittedPaint("pen");
			const ext = this.usableExtent(cam, strokes);
			if (!ext && mayBuild) this.armExtentBuild(cam, strokes, floor);
			this.armOverviewWhenNoExtent(cam, strokes, ext);
			if (this.standIn !== marked) mark = null;
			if (this.standIn && (ext || (mayBuild && !this.extentBuild))) this.dropStandIn();
			if (this.landedDrawn && !this.inQueuedFrame) this.dropStandIn();
			if (this.standIn && !ext && !mayBuild && !this.extentBuild) this.retryStandInLater();
			const stand = !ext && this.standIn ? this.usableStandIn(strokes, true, cam) : null;
			this.inkShown = stand?.shows ?? null;
			if (ext && this.copyFromExtent(ext, cam, null)) {
				this.lastWholePaint = { x: cam.x, y: cam.y, zoom: cam.zoom, backing: this.committedBacking ?? 0 };
				this.paintedShownMoves = ext.shownMoves;
				if (probeArmed) paintPurgeSentinel(this.committedCtx);
			} else if (stand && !this.inQueuedFrame) {
				this.standInDeferrals++;
				this.damage.addAll();
				this.scheduleRepaint("partial");
			} else if (stand && this.inQueuedFrame && mark && this.standInMarkHolds(mark, cam, strokes)) {
				stand.mark = mark;
			} else if (stand && this.copyFromStandIn(stand, cam, null, strokes, floor)) {
				this.standInCopies = (this.standInCopies ?? 0) + 1;
				this.paintedShownMoves = stand.shownMoves;
				this.lastWholePaint = null;
				if (probeArmed) paintPurgeSentinel(this.committedCtx);
			} else {
				countWholePaint(this, cam);
				this.inkShown = null;
				this.paintedShownMoves = this.shownMoves;
				if (!this.highlightPairDeferred) drawCommitted(this.highlightCtx, cam, strokes, this.cssWidth, this.cssHeight, true, "highlighter", undefined, floor);
				drawCommitted(this.committedCtx, cam, strokes, this.cssWidth, this.cssHeight, true, "pen", probeArmed, floor);
			}
			this.highlightBlank = !strokes.some(stroke => stroke.tool === "highlighter");
			this.committedBlank = !probeArmed && !strokes.some(stroke => stroke.tool !== "highlighter");
			if (this.heldRaster) this.landHeldRaster(!!stand && !this.inQueuedFrame);
		} else if (work.length > 0) {
			const last = this.lastWholePaint;
			if (last && (last.x !== cam.x || last.y !== cam.y || last.zoom !== cam.zoom)) this.lastWholePaint = null;
			if (!this.highlightPairDeferred) this.markCommittedPaint("highlighter");
			this.markCommittedPaint("pen");
			const walk = this.indexDirty && this.paintMoving === true;
			if (walk) this.cullWalks = (this.cullWalks ?? 0) + 1;
			else if (this.indexDirty) this.rebuildIndex(strokes, "lazy");
			const follow = this.lineAnchors.follow, withGroups = follow.any;
			const ext = this.usableExtent(cam, strokes);
			const stand = !ext && this.standIn ? this.usableStandIn(strokes, false, cam) : null;
			for (const rect of work) {
				if (ext && this.copyFromExtent(ext, cam, rect)) continue;
				if (stand && this.copyFromStandIn(stand, cam, rect, strokes, floor)) continue;
				const left = Math.max(rect.x, cam.x), top = Math.max(rect.y, cam.y);
				const right = Math.min(rect.x + rect.width, cam.x + this.cssWidth / cam.zoom), bottom = Math.min(rect.y + rect.height, cam.y + this.cssHeight / cam.zoom);
				if (!(right > left && bottom > top)) continue;
				const k = cam.zoom * (this.committedCanvas.width / this.cssWidth);
				const out = (v: number, o: number, f: (n: number) => number) => (k > 0 && Number.isFinite(k) ? o + f((v - o) * k) / k : v);
				const sl = out(left, cam.x, Math.floor), st = out(top, cam.y, Math.floor);
				const sr = out(right, cam.x, Math.ceil), sb = out(bottom, cam.y, Math.ceil);
				const onCanvas = { x: sl, y: st, width: sr - sl, height: sb - st };
				const found = walk ? strokesIn(strokes, onCanvas) : this.strokeIndex.query(onCanvas);
				const hit = withGroups ? found.filter((s) => follow.groupOf(s.id) === undefined) : found;
				if (this.highlightPairDeferred && hit.some(stroke => stroke.tool === "highlighter")) {
					this.allocateHighlightPair();
					this.markCommittedPaint("highlighter");
					drawCommitted(this.highlightCtx, cam, strokes, this.cssWidth, this.cssHeight, true, "highlighter", undefined, floor);
				}
				if (!this.highlightPairDeferred) drawRegion(this.highlightCtx, cam, hit, onCanvas, true, "highlighter", floor);
				drawRegion(this.committedCtx, cam, hit, onCanvas, true, "pen", floor);
			}
			if (probeArmed) paintPurgeSentinel(this.committedCtx);
			if (withGroups) this.attachedLayer?.moved(work);
		}
		if (work === "all") { this.paintedStrokeCount = strokes.length; this.paintedPath = this.filePath(); }
		if (this.damage?.isEmpty !== false) {
			const now = this.filePath();
			this.paintedGeneration = now && !this.spaceSnapshot ? inlineInk.generation(now) : -1;
		}
		this.paintAttached(cam, work === "all");
		paintHeldTags(this, this.committedCtx, cam, work, this.cssWidth, this.cssHeight);
		return probeArmed;
	}

	function repaint(this: InkOverlayPlugin): void {
		const opening = this.inkOpening;
		if (opening?.file && opening.file !== this.currentFile()) {
			opening.holdPaint();
			return;
		}
		const hidden = this.hiddenInkLayers;
		const deferrals = this.standInDeferrals;
		if (hidden) this.damage.addAll();
		const reveal = hidden && (() => {
			if (this.standInDeferrals !== deferrals) return;
			for (const [layer, visibility] of hidden) layer.setCssStyles({ visibility });
			this.hiddenInkLayers = undefined;
		});
		if (this.deferPinchRaster()) {
			if (!this.damage.isEmpty) this.armDeferredRepaint();
			return;
		}
		this.restorePinchLayers();
		if (!this.container) return;
		if (this.pinchPreview && this.lastPaintCam !== null) {
			const work = this.damage.take();
			if (work === "all" || work.length > 0) {
				const path = this.filePath();
				this.paintMoving = false;
				paintPageImages(this, inlineInk, path, this.lastPaintCam);
				this.paintCommittedWork(this.lastPaintCam, work, path ? this.committedStrokes(this.freeStrokes(path)) : []);
				if (work === "all") reveal?.();
			}
			return;
		}
		if ((this.winRef.devicePixelRatio || 1) !== this.dpr) {
			this.handleResize();
			return;
		}
		const diag = diagnosticsEnabled();
		this.bandCarriedThisFrame = false;
		const bandMove = this.syncBand();
		if (bandMove === "resized") {
			this.handleResize();
			return;
		}
		const panBaked = this.rasterPanNeedsBake();
		if (panBaked) {
			this.rasterPan = this.rasterPanTarget();
			this.writeInkLayerTransform();
			this.wet.clear(this.cssWidth, this.cssHeight);
			this.highlightWet.clear(this.cssWidth, this.cssHeight);
			this.tail.clearAll(this.cssWidth, this.cssHeight);
			this.tail.prepareLive(null, null);
			this.spaceFeedbackKey = null;
			this.router?.refreshRect();
		}
		const syncAt = diag ? performance.now() : 0;
		this.syncCamera();
		const syncCameraMs = diag ? performance.now() - syncAt : 0;
		const path = this.filePath();
		const strokes = path ? this.committedStrokes(this.freeStrokes(path)) : [];
		const cam = inkCamera(this);
		if (panBaked && this.cssScale < 1) this.carryBakedPan(cam, strokes.length);
		const last = this.lastPaintCam;
		const damageIn = this.damage.take();
		const plan = committedRepaintPlan(last, cam, damageIn, this.committedBacking ?? 0);
		const work = plan.work;
		this.lastPaintCam = plan.painted;
		if (this.pinchPreview) {
			this.clearPreviewInkOffset();
			this.previewAnchorStale = true;
		}
		const paintAt = diag ? performance.now() : 0;
		this.extentMayBuild = this.extentBuildAllowed();
		this.paintMoving = last !== null && (last.x !== cam.x || last.y !== cam.y || last.zoom !== cam.zoom);
		if (this.paintMoving) this.lastMovingPaintAt = performance.now();
		paintPageImages(this, inlineInk, path, plan.painted ?? cam);
		const queued = this.inQueuedFrame;
		if (last === null && !this.wholePaintSite) this.inQueuedFrame = true;
		let probeArmed: boolean;
		try { probeArmed = this.paintCommittedWork(cam, work, strokes); } finally { this.inQueuedFrame = queued; }
		if (work === "all") reveal?.();
		const paintMs = diag ? performance.now() - paintAt : 0;
		if (
			purgeProbeDue({
				armed: probeArmed,
				scrollRepaint: this.repaintScrollOnly,
				foundWork: work === "all" || work.length > 0,
				strokeOwnsFrame: this.frame.locked,
				noteHasInk: strokes.length > 0,
				now: performance.now(),
				lastProbe: this.lastPurgeProbe,
			})
		) {
			this.lastPurgeProbe = performance.now();
			if (purgeDetected(readPurgeSentinel(this.committedCtx))) {
				this.scheduleRepaint("purge-heal");
			}
		}
		if (!this.selection.isEmpty || this.lassoActive || this.spaceLineY !== null || this.spacePreview)
			this.redrawSelectionUI();
		if (diagnosticsEnabled()) {
			let driftX = 0;
			let driftY = 0;
			if (this.frame.locked) {
				const fresh = this.freshFrame();
				if (fresh) {
					driftX = fresh.x - this.camera.x;
					driftY = fresh.y - this.camera.y;
				}
			}
			scrollProbeRepaint({
				camX: this.camera.x,
				camY: this.camera.y,
				documentTop: this.lastSyncDocumentTop,
				contentLeft: this.lastSyncContentLeft,
				rectLeft: this.lastSyncRectLeft,
				rectTop: this.lastSyncRectTop,
				scale: this.scale,
				scrollLeft: this.view.scrollDOM.scrollLeft,
				scrollTop: this.view.scrollDOM.scrollTop,
				strokesDrawn: strokes.length,
				locked: this.frame.locked,
				driftX,
				driftY,
				work: work === "all" ? "all" : `${work.length} rect`,
				allFrom: plan.sources.join("+"),
				panBaked,
				damageIn: damageIn === "all" ? "all" : `${damageIn.length} rect`,
				camDeltaX: last ? cam.x - last.x : undefined,
				camDeltaY: last ? cam.y - last.y : undefined,
				bandMoved: bandMove === "moved",
				carried: this.bandCarriedThisFrame,
				syncCameraMs,
				paintMs,
			});
		}
		this.updateExtent();
		if (this.indexDirty) this.scheduleIndexIdle();
	}

	function rebuildIndex(this: InkOverlayPlugin, strokes: readonly InkStroke[], why: "lazy" | "idle"): void {
		const path = this.filePath();
		const list = path && this.lineAnchors.follow.any ? this.committedStrokes(this.noteStrokes(path)) : strokes, order = this.lineAnchors.storeOrder(list);
		this.strokeIndex.rebuild(list, order?.depths, order?.pending);
		this.indexDirty = false;
		this.firstsWaiting = null;
		const n = (this.indexRebuilds ??= { lazy: 0, idle: 0 });
		n[why]++;
	}

	function scheduleIndexIdle(this: InkOverlayPlugin): void {
		if (this.indexIdle != null) return;
		const w = this.winRef as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
		const run = () => {
			this.indexIdle = null;
			if (!this.container || !this.indexDirty) return;
			const wait = EXTENT_SCROLL_QUIET_MS - (performance.now() - Math.max(this.lastScrollAskAt, this.lastMovingPaintAt ?? -Infinity));
			if (wait > 0) {
				this.indexIdle = w.setTimeout(() => { this.indexIdle = null; this.scheduleIndexIdle(); }, Math.ceil(wait));
				return;
			}
			const path = this.filePath();
			this.rebuildIndex(path ? this.committedStrokes(this.noteStrokes(path)) : [], "idle");
		};
		this.indexIdle = w.requestIdleCallback ? w.requestIdleCallback(run, { timeout: 500 }) : w.setTimeout(run, 50);
	}

export function installInkOverlayRepaint(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		committedCtxFor,
		paintCommittedWork,
		armOverviewWhenNoExtent,
		repaint,
		rebuildIndex,
		scheduleIndexIdle,
	});
}
