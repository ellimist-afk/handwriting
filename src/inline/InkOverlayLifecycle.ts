import { closeImages, mountImages } from "../images/NoteImageLayer";
import { inkEffect } from "./InkHistory";
import { runBlockHistory } from "../blocks/BlockOwnership";
import { redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { Notice, Platform, editorInfoField, type MarkdownView } from "obsidian";
import { runGatedCommand } from "../CommandPaletteSplit";
import { unmountDocumentAnchor } from "./DocumentAnchor";
import { noteCameras } from "./NoteCamera";
import { oldHeights } from "./LineAnchor";
import { watchNoteOwners } from "./NoteRename";

const NOTE_CAMERA_REST_MS = 500;
import { tipMode } from "./TipMode";
import { MobileTools, ensureNoteZoomControls, destroyNoteZoomControls, type MobileToolsHost } from "./MobileTools";
import { clipboardSize } from "./InkClipboard";
import { getPenToolsMode, penSeenThisSession, penToolsVisible } from "./PenToolsMode";
import { deviceHasTouch } from "./DeviceInput";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { traceCameraRestore, traceFontRefTaken, traceNoteOpen, type CameraRestoreOutcome, type FontRefTakenVia } from "../diag/NoteTraceRows";
import { noteHandInput, scrollJumpCheck } from "../diag/ScrollJumpTrace";
import { routineNoticesVisible } from "../diag/RoutineNotices";
import { HIGHLIGHTER_ALPHA } from "../ink/PenStyle";
import { colorsFor, getInkColorHex } from "../ink/InkColor";
import { applyInkPreset, forgetInkPreset, inkPresetsFor, starInkPreset } from "../ink/InkPresets";
import { InkTool } from "../ink/Stroke";
import { TailRenderer } from "../ink/TailRenderer";
import { WetInkRenderer } from "../ink/WetInkRenderer";
import { runDetached } from "../util/Detached";
import { lassoDeleteNotice } from "./InlineSelectionDelete";
import { InkLayerHitTest } from "./InkLayerHitTest";
import { clearMetadataVisibility, isMetadataMutation, updateMetadataVisibility } from "./MetadataVisibility";
import { inkChangeRearmsNotice } from "./EmptyPageNotice";
import { setKeyboardFocus, syncPenKeyboardHold } from "./InlineFocus";
import { headKeyTurnsTyping, noteTyping, noteWriting } from "../images/NoteImageInput";
import { onInkChanged } from "./InkEvents";
import { discardUndoTrace } from "../diag/UndoHistoryTrace";
import { MAX_PINCH_SCALE, MIN_PINCH_SCALE } from "./PinchScale";
import { canvasForNote, onCanvasOverrideChanged } from "./CanvasNoteOverride";
import { fontZoomFactor, visualToNote } from "./ZoomScale";
import { InlinePenRouter, bandEraserIntent } from "./InlinePenRouter";
import { mouseInkEnabled, toolPickedHere } from "./MouseInk";
import { penInkEnabled } from "./PenInk";
import { followPenOnlyGate, mountPenOnlyGate, penOnlyEnabled, penOnlyPassedLift, penOnlyPassing, refreshPenOnlyGate, textLinesBox, unmountPenOnlyGate } from "./PenOnlyTouch";
import { fingerInkEligible } from "./FingerInk";
import { setHitProbeContext } from "./PenHitProbe";
import { surfaceExtents, ZERO_EXTENT } from "./SurfaceExtent";
import { scrollProbeScroll, scrollProbeWheel } from "./ScrollProbe";
import { installMethods } from "./InstallMethods";
import { hearChromeMouse } from "./ChromeMouse";
import { canvasNearX, catchRegularPage, pannedPages, regularPanBounds, placeRegularCamera, scrollUnderGlide, wheelCanvasReach } from "./InkOverlayPanSettle";
import { AttachedLayer } from "./InkOverlayAttachedLayer";
import { applyToolbarPlacement, armMouseInkQuietlyEverywhere, commitEraserRadius, copySelectionNotice, copySelectionNoticeIsRoutine, cutSelectionNotice, cutSelectionNoticeIsRoutine, enabled, getEraserRadiusPx, getEraserWholeStrokes, getInkSizeMult, getInlineEraserMode, getInlineLassoMode, getInlinePanMode, getInlineSpaceMode, getInlineTool, INLINE_DESYNCHRONIZED, inlineInk, inlineTool, instances, metrics, OVERSCROLL_GIVE_PX, persistEraserMode, persistInkSize, pickStripColor, PINCH_SCROLL_QUIET_MS, releaseMouseInkQuietlyEverywhere, scrollExpansionEnabled, setEraserRadiusPx, setEraserWholeStrokes, setInkSizeMult, type InkOverlayPlugin } from "./InkOverlay";
import { releaseZoomRoom, scheduleRoomCheck } from "./InkOverlayZoomApi";
import { panOwnsView, traceContact } from "./InkOverlayPenPath";
import { layerMoved } from "./PageUnderPen";

type UnloadFn = (this: unknown, file: unknown) => unknown;

interface UnloadWrap {
	settle: (() => void) | null;
	takeOff(): boolean;
}

const unloadWraps = new WeakMap<object, UnloadWrap>();

const bottomGaps = new WeakMap<object, { zoom: number; left: number; top: number; gap: number; room: number }>();

function wrapViewUnload(view: unknown, settle: () => void): (() => void) | null {
	const v = view as { onUnloadFile?: UnloadFn } | null;
	const own = v?.onUnloadFile;
	if (!v || typeof own !== "function") return null;
	let wrap = unloadWraps.get(v);
	if (!wrap) {
		const had = Object.prototype.hasOwnProperty.call(v, "onUnloadFile");
		const entry: UnloadWrap = { settle: null, takeOff: () => false };
		const settleNow = <T>(done?: T): T | undefined => {
			try {
				entry.settle?.();
			} catch (err) {
				console.error("[handwriting] ending a pen stroke before the note closed failed", err);
			}
			return done;
		};
		const wrapped: UnloadFn = function (this: unknown, file: unknown) {
			settleNow();
			const done = own.call(this, file);
			return done instanceof Promise ? done.then(settleNow) : done;
		};
		entry.takeOff = () => {
			if (v.onUnloadFile !== wrapped) return false;
			if (had) v.onUnloadFile = own;
			else delete v.onUnloadFile;
			return true;
		};
		v.onUnloadFile = wrapped;
		unloadWraps.set(v, entry);
		wrap = entry;
	}
	const held = wrap;
	held.settle = settle;
	return () => {
		if (held.settle !== settle) return;
		held.settle = null;
		if (held.takeOff()) unloadWraps.delete(v);
	};
}

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		mount(): void;
		loadInk(path: string | null): void;
		inkOpening?: { readonly identity: symbol; readonly file: unknown; holdPaint(): void; renamed(): void;
			shown?: boolean;
			fileInk?: number;
			counted?: boolean;
			written: { y: number };
			short?: { zoom: number; left: number; top: number } };
		hiddenInkLayers?: Map<HTMLElement, string>;
		adoptStoredFontRef(path: string, via?: FontRefTakenVia | "open"): void;
		releaseHeldFontRef(): number;
		updateHandwritingPageClass(): void;
		ensurePenTools(): void;
		prepareFingerInk(): void;
		ensurePenToolsInner(): void;
		penToolsWanted(): boolean;
		releaseBackings(): void;
		watchBackingRestore(): void;
		askRestorePass(): void;
		unwatchBackingRestore(): void;
		dropRestoredPictures(): void;
		backingRestored?: boolean;
		backingRestoreWatch?: { fn: () => void; canvases: HTMLCanvasElement[] } | null;
		backingRestoreRaf?: number;
		unmount(): void;
		windowMoved(win: Window): void;
		windowMoveWatchOff?: (() => void) | null;
		chromeMouseOff?: (() => void) | null;
		unloadWrapOff?: (() => void) | null;
		headKeysOff?: (() => void) | null;
		destroy(): void;
		saveNoteCamera(reason?: "rest" | "leave"): void;
		noteCameraMoved(): void;
		noteCameraRestTimer?: number | null;
		noteCameraMovedAt?: number;
		restoreWhenSized?: boolean;
		armNoteCameraRestore(path: string | null): void;
		restoreNoteCamera(path: string): CameraRestoreOutcome;
	}
}

	function mount(this: InkOverlayPlugin): void {
		if (this.container || !enabled || this.destroyed) return;
		this.retiring = false;
		this.ignoreHeldPinch = false;
		const info = this.view.state.field(editorInfoField, false);
		if (info === undefined || !info.file) return;
		if (!this.ownsMarkdownEditorRoot()) return;
		this.invalidateReloadBindings(this.lastPath, this.filePath());
		this.reloadCameraSettlement = null;

		const host = this.view.dom;
		if (this.winRef.getComputedStyle(host).position === "static") {
			host.setCssStyles({ position: "relative" });
			this.hostPositionPatched = true;
		}
		const scroller = this.view.scrollDOM;
		if (this.winRef.getComputedStyle(scroller).position === "static") {
			scroller.setCssStyles({ position: "relative" });
			this.scrollPositionPatched = true;
		}
		this.writeGutterTravel(1);
		const container = scroller.createDiv({ cls: "handwriting-ink-overlay" });
		this.container = container;
		container.setCssStyles({
			position: "absolute",
			left: "0",
			top: "0",
			width: "0",
			height: "0",
			overflow: "hidden",
			pointerEvents: "none",
			zIndex: "250",
		});

		const layer = container.createDiv({ cls: "handwriting-ink-layer" });
		this.inkLayer = layer;
		layer.setCssStyles({
			position: "absolute",
			inset: "0",
			pointerEvents: "none",
		});

		const canvas = (): HTMLCanvasElement => {
			const c = layer.createEl("canvas");
			c.setCssStyles({
				position: "absolute",
				inset: "0",
				pointerEvents: "none",
			});
			return c;
		};
		mountImages(this, layer, info.app);
		this.highlightCanvas = canvas();
		this.highlightWetCanvas = canvas();
		this.highlightCanvas.setCssStyles({ opacity: String(HIGHLIGHTER_ALPHA) });
		this.highlightWetCanvas.setCssStyles({ opacity: String(HIGHLIGHTER_ALPHA) });
		const attachedHl = canvas();
		attachedHl.setCssStyles({ opacity: String(HIGHLIGHTER_ALPHA) });
		this.committedCanvas = canvas();
		const attachedPen = canvas();
		this.attachedLayer = new AttachedLayer(attachedPen, attachedHl, () => createEl("canvas"));
		this.wetCanvas = canvas();
		this.wetTileCanvas = canvas();
		this.tailCanvas = canvas();
		this.tailWashed = false;

		const ctx = this.committedCanvas.getContext("2d");
		const hctx = this.highlightCanvas.getContext("2d");
		if (!ctx || !hctx) {
			this.unmount();
			return;
		}
		this.committedCtx = ctx;
		this.highlightCtx = hctx;
		this.wet = new WetInkRenderer(this.wetCanvas, INLINE_DESYNCHRONIZED);
		this.wet.smooth = true;
		this.wet.shape = true;
		this.highlightWet = new WetInkRenderer(this.highlightWetCanvas, INLINE_DESYNCHRONIZED);
		this.highlightWet.smooth = true;
		this.highlightPairDeferred = true;
		for (const c of [this.highlightCanvas, this.highlightWetCanvas]) {
			c.width = 0;
			c.height = 0;
		}
		this.highlightWet.noteBackingCleared();
		this.highlightBlank = true;
		this.wetDeferred = false;
		this.wetReleaseOff = (this.winRef as unknown as { HW_ARM_W_OFF?: unknown } | undefined)?.HW_ARM_W_OFF === true;
		this.activeWet = this.wet;
		this.tail = new TailRenderer(this.tailCanvas);

		this.penCursorEl = container.ownerDocument.body.createDiv({ cls: "handwriting-pen-cursor" });
		this.penCursorEl.setCssStyles({ position: "fixed", left: "0", top: "0", zIndex: "10000", display: "block", opacity: "0" });
		this.penCursorPinned = true;
		this.penCursorEl.setAttribute("aria-hidden", "true");
		const scrollDOM = this.view.scrollDOM;
		if ("onWindowMigrated" in scrollDOM) {
			this.windowMoveWatchOff = scrollDOM.onWindowMigrated((win) => this.windowMoved(win));
		}
		this.unloadWrapOff = wrapViewUnload(info, () => {
			this.closing = this.view?.dom?.isConnected === false;
			this.router?.settleHeldLift("note switch");
			if (!this.blockContact || this.erased?.length) this.endLiveGestureForHistory();
			this.router?.finishActiveStroke();
			this.closing = false;
		});
		const head = (info as Partial<MarkdownView>).containerEl;
		const onHeadKey = (ev: KeyboardEvent) => { if (headKeyTurnsTyping(ev)) noteTyping(container); };
		head?.addEventListener("keydown", onHeadKey, { capture: true });
		this.headKeysOff = () => head?.removeEventListener("keydown", onHeadKey, { capture: true });
		this.eraserEl = container.createDiv({ cls: "handwriting-eraser-cursor" });
		this.eraserEl.setAttribute("aria-hidden", "true");

		try {
			this.ensurePenTools();
		} catch (err) {
			console.error("[handwriting] pen tools strip failed to mount", err);
		}

		const layerHit = new InkLayerHitTest(layer, { win: () => this.winRef, anyPenDown: () => this.router?.anyPenClaimed() ?? false });
		this.router = new InlinePenRouter(
			this.view.scrollDOM,
			container,
			{
				onPenDown: (s, ev) => {
					noteWriting(container);
					layerHit.offDuring(() => this.penDown(s, ev));
					traceContact(this, ev);
					panOwnsView(this);
				},
				onPenClaim: (live) => layerHit.claimed(live),
				onViewportInput: () => {
					if (this.ignoreHeldPinch && !this.router?.touchPos.size) this.ignoreHeldPinch = false;
					if (!this.canvasMode) this.retryCanvasOffReset("input");
					const lift = this.panAnchorHold;
					if (lift?.outcome === "pending" && lift.attempts === 0 && lift.toScale !== lift.fromScale) {
						(this.view as unknown as { measure(): void }).measure();
						this.router?.refreshRect();
					}
					if (!this.pinchPreview) this.endPreviewPaper("input");
					this.cancelOverscrollBounce();
					this.retirePanSettle("viewport input");
					delete this.inkOpening?.short;
				},
				onBeforePenDown: () => this.beforePenDown(),
				onPenHover: (s, pt) => {
					layerHit.hovered(pt);
					this.showPenCursor(s, pt);
					this.attachHover(s, pt);
				},
				onPenLeave: () => {
					layerHit.ended();
					this.hidePenRing();
				},
				onForeignPointer: () => {
					layerHit.ended();
					this.hidePenCursor();
				},
				onHandOnGlass: () => {
					if (this.router?.isStroking) return;
					if (this.mouseRingLit()) this.hidePenCursor();
					else this.hidePenRing();
				},
				onPinch: (phase, ratio, centroid) => { if (!this.ignoreHeldPinch) this.pinch(phase, ratio, centroid); },
				overscrollAllowancePx: () =>
					this.canvasMode ? OVERSCROLL_GIVE_PX * (this.viewportLayout?.externalScale ?? 1) + canvasNearX(this) :
						regularPanBounds(this) ? OVERSCROLL_GIVE_PX * this.viewportLayout!.externalScale + 64 : 0,
				onOverscrollPull: (x, y) => this.holdOverscrollGive(x, y),
				onOverscrollRelease: () => this.releaseOverscrollGive(),
				onPenRaw: (samples, ev) => this.penRaw(samples, ev),
				onPenMove: (_ev, count) => metrics.recordEvent("move", count, 0, false),
				onPenUp: (ev) => {
					if (oldHeights.has(this.view)) this.measureOutOfPane();
					this.penUp(ev);
					this.drawOwedLines();
					const picture = this.extentRaster ?? this.overview;
					if (!picture || !this.lastPaintCam || this.retiring || picture.path !== this.filePath() ||
						picture.generation === inlineInk.generation(picture.path)) return;
					const strokes = this.committedStrokes(this.freeStrokes(picture.path));
					this.armOverviewBuild(this.lastPaintCam, strokes, "ink");
				},
				onAllContactsLifted: () => { this.ignoreHeldPinch = false; this.resumeStrandedPan(); },
				onTapLift: (sample, ev) => penOnlyPassedLift(ev) || this.tapReleasesSelection(sample, ev),
				easePlaying: () => (this.bounceState?.raf ?? 0) !== 0,
				fingerInk: () =>
					fingerInkEligible({
						isIosApp: Platform.isIosApp,
						isPhone: Platform.isPhone,
						toolPicked: toolPickedHere(),
						penInkEnabled: penInkEnabled(),
						tipMode: tipMode(),
						tool: inlineTool,
					}),
				onFingerInkCancelled: () => this.cancelFingerInkForPinch(),
				claimTouch: (s) => !penOnlyPassing(this) && this.selectionTouchClaim(s),
				pinchZoom: () => this.noteZoomOn(),
				touchJoinsNoPinch: (penWithinTail) => !this.canvasMode && (penWithinTail || penOnlyEnabled()),
				penLeaveEndsHoverHold: () => true,
			penOff: () => !penInkEnabled() || this.scaleGeometryValid === false,
			claimBandContact: (ev) =>
				bandEraserIntent(
					ev.pointerType,
					ev.buttons,
					ev.button,
					tipMode() === "eraser",
					mouseInkEnabled()
				),
			describeChrome: (target) => this.mobileTools?.traceState(target) ?? "no strip mounted",
			onStrokeAbandoned: () => this.strokeAbandoned(),
			},
			() => this.cssScale,
			"none",
			() => {
				this.rasterInputPan.x = this.inkInputPanX(); this.rasterInputPan.y = this.inkInputPanY();
				return this.rasterInputPan;
			}
		);
		this.chromeMouseOff = hearChromeMouse(this);
		mountPenOnlyGate(this, this.view.scrollDOM, this.winRef, () => this.router?.penOff() ?? false, {
			host: () => this.chromeHost(),
			canvasOn: () => this.canvasMode,
			column: () => textLinesBox(this.view.contentDOM),
		}, () => this.router?.anyGateBlocksNewTouch(performance.now()) ?? false, onBlockLockButton);

		this.router.onNativePan = () => {
			if (this.noteCameraRestore && !this.canvasMode) this.noteCameraMoved();
		};
		this.router.panRegularPage = (dx, dy) => {
			const b = regularPanBounds(this);
			if (!b) return null;
			if (this.noteCameraRestore && (dx || dy)) {
				this.noteCameraRestore = null;
				this.restoreWhenSized = false;
			}
			catchRegularPage(this, b);
			if (dx) pannedPages.add(this.regularPage!);
			const x = b.left - this.panX() - dx, y = b.top - this.panY() - dy;
			const left = Math.max(-b.nearX, Math.min(b.farX - b.gx, x));
			const top = Math.max(0, Math.min(b.farY - b.gy, y));
			if (this.bounceState) this.cancelOverscrollBounce();
			placeRegularCamera(this, left / b.scale, top / b.scale);
			this.noteCameraMoved();
			this.scheduleRepaint("scroll");
			return { pullX: left - x, pullY: top - y, xPinned: left !== x, yPinned: top !== y };
		};
		this.router.setCanvasMomentumDisabled(this.canvasMode);
		this.watchBackingRestore();
		this.resizeObserver = new ResizeObserver(() => this.handleResize());
		this.resizeObserver.observe(host);
		this.contentResizeObserver = new ResizeObserver((entries) => this.onContentResize(entries?.at(-1)?.contentRect.width));
		this.contentResizeObserver.observe(this.view.contentDOM);
		this.originLineObserver = new ResizeObserver(() => this.originLineResized());
		this.handleResize();

		setHitProbeContext((clientX, clientY) => {
			if (!this.container) return null;
			const rect = this.container.getBoundingClientRect();
			const w = this.camera.screenToWorld(
				visualToNote(clientX - rect.left - this.inkInputPanX(), this.cssScale),
				visualToNote(clientY - rect.top - this.inkInputPanY(), this.cssScale)
			);
			const path = this.filePath();
			const granted = path ? surfaceExtents.get(path) : ZERO_EXTENT;
			return {
				noteX: w.x,
				noteY: w.y,
				scrollLeft: this.view.scrollDOM.scrollLeft,
				scrollTop: this.view.scrollDOM.scrollTop,
				grantedX: granted.x,
				grantedY: granted.y,
				scale: this.scale,
			};
		}, this.view.dom);

		this.scrollFn = () => {
			this.clearSnapPreview();
			const during = this.router?.isStroking ?? false;
			if (during) this.scrollsDuringStroke++;
			this.releaseWetIfIdle();
			const scroller = this.view.scrollDOM;
			const last = this.scrollResidual;
			if (this.regularPage && !during && !this.frame.locked && !this.pinchPreview && !this.bounceState &&
				!this.panAnchorHold && !this.router?.assistEngaged && !this.router?.flingRaf &&
				last && (last.left !== scroller.scrollLeft || last.top !== scroller.scrollTop)) {
				const b = regularPanBounds(this);
				if (b && (this.viewportPan.x || this.viewportPan.y || b.left > b.farX || b.top > b.farY)) {
					placeRegularCamera(this, (b.left - this.viewportPan.x) / b.scale, (b.top - this.viewportPan.y) / b.scale);
				}
			}
			const scrollLeft = scroller.scrollLeft;
			const scrollTop = scroller.scrollTop;
			this.noteCameraMoved();
			if (this.previewPaperEl && (scrollLeft !== this.paperScrollLeft || scrollTop !== this.paperScrollTop)) {
				this.paperScrollLeft = scrollLeft; this.paperScrollTop = scrollTop; this.writePaperPan();
			}
			const hold = this.panAnchorHold;
			if (hold && (scrollLeft !== hold.left || scrollTop !== hold.top)) this.retirePanSettle("a scroll off the settle target");
			const residual = this.scrollResidual;
			if (residual && (scrollLeft !== residual.left || scrollTop !== residual.top)) {
				const page = this.regularPage;
				if (residual.x || residual.y || (page && page.editorHeight === this.view.contentHeight)) {
					const atEnd = (v: number, max: number) => v <= 0 || v >= max;
					const x = residual.x && atEnd(scrollLeft, scroller.scrollWidth - scroller.clientWidth) ? 0 : residual.x;
					const y = residual.y && atEnd(scrollTop, scroller.scrollHeight - scroller.clientHeight) ? 0 : residual.y;
					this.setScrollResidual(x, y, scrollLeft, scrollTop);
				}
			}
			if (!during) this.router?.refreshRect();
			else if (this.frame.locked) { this.predReal = []; this.predLastTail = []; layerMoved(this); }
			if (diagnosticsEnabled()) {
				scrollProbeScroll(scrollLeft, scrollTop, during);
				scrollJumpCheck(scroller, scrollTop, during);
			}
			if (performance.now() - this.pinchScrollAt < PINCH_SCROLL_QUIET_MS) {
				if (!this.pinchPreview) this.armDeferredRepaint();
				return;
			}
			const path = this.filePath();
			if (path) this.scrollExpansion?.sample(path, this.canvasMode, scrollLeft, scrollTop);
			if (path && surfaceExtents.owesShrinkX(path)) scheduleRoomCheck(this, path);
			this.scheduleRepaint("scroll");
		};
		this.view.scrollDOM.addEventListener("scroll", this.scrollFn, { passive: true });
		this.wheelFn = (e: WheelEvent) => {
			if (!this.pinchPreview) this.endPreviewPaper("input");
			this.retirePanSettle("wheel");
			delete this.inkOpening?.short;
			if (!diagnosticsEnabled()) return;
			noteHandInput(this.view.scrollDOM, "wheel");
			scrollProbeWheel(
				e,
				this.view.scrollDOM.scrollLeft,
				this.view.scrollDOM.scrollTop,
				this.router?.isStroking ?? false
			);
		};
		this.view.scrollDOM.addEventListener("wheel", this.wheelFn, {
			capture: true,
			passive: true,
		});
		this.ctrlWheelFn = (e: WheelEvent) => {
			if (this.noteCameraRestore && !this.canvasMode && !e.ctrlKey && !e.metaKey &&
				(this.view.scrollDOM.scrollTop !== 0 || this.view.scrollDOM.scrollLeft !== 0)) this.noteCameraMoved();
			if (this.canvasOffResetPending && !e.ctrlKey && !e.metaKey && !e.defaultPrevented && e.cancelable) {
				this.retryCanvasOffReset("input");
			}
			const bounds = regularPanBounds(this);
			if (!bounds && !e.ctrlKey && !e.metaKey && !e.defaultPrevented && e.cancelable && !this.pinchPreview &&
				!this.frame.locked && !this.router?.isStroking && wheelCanvasReach(this, e)) {
				this.syncCamera();
				this.scheduleRepaint("scroll");
				this.noteCameraMoved();
				return;
			}
			if (!bounds || e.ctrlKey || e.metaKey || e.defaultPrevented || !e.cancelable ||
				this.pinchPreview || this.frame.locked || this.router?.isStroking) {
				this.wheelZoom(e);
				return;
			}
			const pane = this.viewportLayout!;
			const pixels = (d: number, span: number) => d * (e.deltaMode === 2 ? span * pane.externalScale :
				e.deltaMode === 1 ? this.view.defaultLineHeight * bounds.scale : 1);
			const horizontal = e.shiftKey && !e.deltaX;
			const dx = pixels(horizontal ? e.deltaY : e.deltaX, pane.width);
			const dy = pixels(horizontal ? 0 : e.deltaY, pane.height);
			if (!Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) return;
			e.preventDefault();
			if (dx) pannedPages.add(this.regularPage!);
			if (this.bounceState) scrollUnderGlide(this, bounds, dx, dy);
			else {
				const left = (bounds.left - this.panX() + dx) / bounds.scale;
				const top = (bounds.top - this.panY() + dy) / bounds.scale;
				this.cancelOverscrollBounce();
				placeRegularCamera(this, left, top);
			}
			this.syncCamera();
			this.scheduleRepaint("scroll");
			this.noteCameraMoved();
		};
		this.view.scrollDOM.addEventListener("wheel", this.ctrlWheelFn, {
			capture: true,
			passive: false,
		});
		this.watchResolution();
		this.canvasMode = canvasForNote(this.filePath(), scrollExpansionEnabled);
		this.router?.setCanvasMomentumDisabled(this.canvasMode);
		refreshPenOnlyGate(this);
		this.offCanvasOverride = onCanvasOverrideChanged((p) => { if (p === this.filePath()) this.applyCanvasMode(); });
		this.offInkChanged = onInkChanged((p) => {
			this.frontierCache.invalidate(p);
			if (p === this.filePath()) {
				if (inlineInk.fontRefPx(p) !== null) this.adoptStoredFontRef(p, "ink change");
				this.applyColumnHold();
			}
			if (inkChangeRearmsNotice(inlineInk.inkPresence(p))) this.emptyNotice.forget(p);
			this.pruneSelectionOnInkChange(p);
		});
		this.lastPath = this.filePath();
		this.lastFile = this.currentFile();
		this.armNoteCameraRestore(this.lastPath);
		if (diagnosticsEnabled()) traceNoteOpen("mount", this.noteCameraRestore !== null, this.view.hasFocus);
		this.updateHandwritingPageClass();
		this.loadInk(this.lastPath);
		this.requestLineSignature();
	}

	function loadInk(this: InkOverlayPlugin, path: string | null): void {
		this.inkOpening = undefined;
		if (!path) return;
		const loaded = inlineInk.ensureLoaded(path, true);
		watchNoteOwners(inlineInk, instances, surfaceExtents, noteCameras);
		const container = this.container, file = this.currentFile();
		const identity = inlineInk.captureHistoryIdentity(path);
		let resume: (() => void) | undefined;
		const opening: NonNullable<InkOverlayPlugin["inkOpening"]> = this.inkOpening = {
			identity, file,
			written: [...instances].find((p) => p !== this && p.container && p.filePath() === path)?.inkOpening?.written ?? { y: 0 },
			holdPaint: () => {
				const hidden = this.hiddenInkLayers ??= new Map<HTMLElement, string>();
				for (const layer of [this.inkLayer, this.heldRasterClip]) {
					if (!layer || hidden.has(layer)) continue;
					hidden.set(layer, layer.style.visibility);
					layer.setCssStyles({ visibility: "hidden" });
				}
			},
			renamed: () => {
				if (resume) {
					const finish = resume;
					resume = undefined;
					runDetached(Promise.resolve().then(finish), `load inline ink for ${path}`);
				} else if (this.noteCameraRestore &&
					inlineInk.pathForHistoryIdentity(identity) === this.noteCameraRestore) {
					this.armNoteCameraRestore(this.noteCameraRestore);
				}
				if (this.hiddenInkLayers && file === this.currentFile() && !this.repaintQueued &&
					inlineInk.pathForHistoryIdentity(identity) === this.filePath()) this.scheduleRepaint();
			},
		};
		this.adoptStoredFontRef(path);
		this.applyColumnHold();
		runDetached(
			loaded.then((changed) => {
				const finish = () => {
					if (this.inkOpening !== opening || this.retiring || !container || this.container !== container) return;
					const bound = this.currentFile();
					const current = this.filePath();
					const recordPath = inlineInk.pathForHistoryIdentity(identity);
					if (!current || !recordPath) return;
					if (current !== recordPath || this.lastPath !== current || bound !== file) {
						if (file && bound !== file) opening.holdPaint();
						resume = finish;
						return;
					}
					opening.fileInk = inlineInk.isLoaded(current) && inlineInk.hasInk(current) ? Infinity : 0;
					opening.shown = false;
					if (changed) this.inkPaintAwaitsMeasure = true;
					this.adoptStoredFontRef(current);
					this.applyColumnHold();
					traceCameraRestore("ink read", this.restoreNoteCamera(current));
					if (opening.short?.zoom === this.pinchScaleNow) this.commitCameraScale(opening.short.zoom, opening.short, undefined, false, true, true);
					delete opening.short;
					this.mobileTools?.refresh();
					this.noteZoomControls?.refresh();
					this.updateHandwritingPageClass();
					if (changed || this.hiddenInkLayers) this.scheduleRepaint();
					else if (opening.fileInk) this.scheduleRepaint("scroll");
					this.lineAnchorInkLoaded(current);
				};
				finish();
			}),
			`load inline ink for ${path}`
		);
	}

	function adoptStoredFontRef(this: InkOverlayPlugin, path: string, via: FontRefTakenVia | "open" = "open"): void {
		const stored = inlineInk.fontRefPx(path);
		if (stored !== null && stored === this.refFontPx) return;
		const moves = via !== "open" && (stored ?? 0) !== this.refFontPx;
		if (this.frame.locked) {
			this.heldFontRef = path;
			if (moves) traceFontRefTaken(via, true, this.refFontPx, stored);
			return;
		}
		if (moves) traceFontRefTaken(via, false, this.refFontPx, stored);
		const k = (stored ?? 0) / this.refFontPx, again = usableSize(k) && !!this.lineAnchors?.follow.sizeTaken(k, inlineInk.attachments(path));
		this.refFontPx = stored ?? 0;
		this.lastSyncFontStr = "";
		if (this.container) this.handleResize();
		if (again) this.requestFollowMeasure();
	}

	function usableSize(n: number): boolean {
		return Number.isFinite(n) && n > 0;
	}

	function releaseHeldFontRef(this: InkOverlayPlugin): number {
		const path = this.heldFontRef;
		this.heldFontRef = null;
		if (!path || path !== this.filePath()) return 1;
		if (this.retiring || this.closing) {
			const stored = inlineInk.fontRefPx(path);
			const before = this.refFontPx;
			const drawnPx = this.fontZoom * before;
			if (stored === null || !usableSize(stored) || !usableSize(before) || !usableSize(drawnPx)) return 1;
			const k = stored / before;
			if (!usableSize(k) || k === 1 || !usableSize(drawnPx / stored)) return 1;
			this.fontZoom = fontZoomFactor(drawnPx, stored);
			return k;
		}
		const before = this.refFontPx;
		this.adoptStoredFontRef(path, "lift");
		const after = this.refFontPx;
		return before > 0 && after > 0 ? after / before : 1;
	}

	function updateHandwritingPageClass(this: InkOverlayPlugin): void {
		if (!this.pageClassHost) {
			this.pageClassHost =
				this.view.dom.closest(".markdown-source-view") ?? this.view.dom;
			if (typeof MutationObserver !== "undefined") {
				this.metadataObserver = new MutationObserver((records) => {
					if (!records.some(isMetadataMutation)) return;
					if (this.pageClassHost)
						updateMetadataVisibility(this.pageClassHost, this.headFrontmatterKeys);
				});
				this.metadataObserver.observe(this.pageClassHost.closest(".view-content") ?? this.pageClassHost, {
					childList: true,
					subtree: true,
					attributes: true,
					attributeFilter: ["data-property-key"],
				});
			}
		}
		const path = this.filePath();
		this.pageClassHost.classList.toggle(
			"handwriting-page",
			!!path && inlineInk.isHandwritingPage(path)
		);
		updateMetadataVisibility(this.pageClassHost, this.headFrontmatterKeys);
	}

	function ensurePenTools(this: InkOverlayPlugin): void {
		if (!penInkEnabled()) noteTyping(this.container);
		try {
			refreshPenOnlyGate(this);
		} catch (err) {
			console.error("[handwriting] pen only strips failed", err);
		}
		try {
			this.ensurePenToolsInner();
		} catch (err) {
			console.error("[handwriting] pen tools strip failed", err);
		}
		try {
			syncPenKeyboardHold(this.view.contentDOM);
		} catch (err) {
			console.error("[handwriting] pen keyboard hold failed", err);
		}
	}

	function prepareFingerInk(this: InkOverlayPlugin): void {
		if (
			!fingerInkEligible({
				isIosApp: Platform.isIosApp,
				isPhone: Platform.isPhone,
				toolPicked: toolPickedHere(),
				penInkEnabled: penInkEnabled(),
				tipMode: tipMode(),
				tool: inlineTool,
			})
		) return;
		this.router?.prepareFingerInk();
	}

	function penToolsWanted(this: InkOverlayPlugin): boolean {
		return this.container !== null && penToolsVisible(getPenToolsMode(), Platform.isMobileApp, penSeenThisSession());
	}

	export interface NoteBlockInsert {
		can(view: unknown): boolean;
		insert(view: unknown): Promise<void>;
	}
	let noteBlockInsert: NoteBlockInsert | null = null;
	export function setNoteBlockInsert(fns: NoteBlockInsert | null): void {
		noteBlockInsert = fns;
	}

	function ensurePenToolsInner(this: InkOverlayPlugin): void {
		this.noteZoomControls = ensureNoteZoomControls(this.noteZoomControls, this.container, () => this.chromeHost(), {
				noteViewport: {
					getNoteViewportState: () => this.getNoteViewportState(),
					zoomNoteBy: factor => this.zoomNoteBy(factor),
					resetNoteZoom: () => this.resetNoteZoom(),
					fitHandwriting: () => this.fitHandwriting(),
				},
				notePath: () => this.filePath(),
		});
		const want = this.penToolsWanted();
		if (want && this.mobileTools?.stale()) {
			this.mobileTools.destroy();
			this.mobileTools = null;
		}
		if (want === (this.mobileTools !== null)) return;
		if (!want) {
			this.mobileTools?.destroy();
			this.mobileTools = null;
			return;
		}
		const info = this.view.state.field(editorInfoField, false);
		const app = info?.app as
			| { commands?: { executeCommandById(id: string): void } }
			| undefined;
		if (!app?.commands) return;
		const commands = app.commands;
		this.mobileTools = new MobileTools(this.chromeHost(), {
			exec: (id) => {
				{
					if (id === "editor:undo") runBlockHistory(this.view, undo, inkEffect);
					else if (id === "editor:redo") runBlockHistory(this.view, redo, inkEffect);
					else if (id === "handwriting:delete-selected-ink") {
						const said = lassoDeleteNotice(this.deleteSelectedInk());
						if (said) new Notice(said);
					}
					else if (id === "handwriting:copy-selected-ink") {
						const copied = this.copySelectedInk();
						if (routineNoticesVisible() || !copySelectionNoticeIsRoutine(copied))
							new Notice(copySelectionNotice(copied));
					}
					else if (id === "handwriting:cut-selected-ink") {
						const outcome = this.cutSelectedInk();
						if (routineNoticesVisible() || !cutSelectionNoticeIsRoutine(outcome))
							new Notice(cutSelectionNotice(outcome));
					}
					else if (id === "handwriting:insert-block") {
						const own = this.view.state.field(editorInfoField, false);
						if (noteBlockInsert?.can(own)) runDetached(noteBlockInsert.insert(own), "insert a handwriting block");
					}
					else if (!runGatedCommand(id)) commands.executeCommandById(id);
				}
			},
			activeTool: () => getInlineTool(),
			setPlacement: (corner) => applyToolbarPlacement(corner),
			eraserOn: () => getInlineEraserMode(),
			eraserWholeStroke: () => getEraserWholeStrokes(),
			setEraserWholeStroke: (on) => {
				setEraserWholeStrokes(on);
				persistEraserMode?.(on);
			},
			lassoOn: () => getInlineLassoMode(),
			spaceOn: () => getInlineSpaceMode(),
			panOn: () => getInlinePanMode(),
			toolColor: (tool) => getInkColorHex(tool as InkTool),
			eraserRadiusPx: () => getEraserRadiusPx(),
			setEraserRadiusPx: (px, commit) => {
				setEraserRadiusPx(px);
				if (commit) commitEraserRadius();
			},
			canUndo: () => undoDepth(this.view.state) > 0,
			canRedo: () => redoDepth(this.view.state) > 0,
			canPasteInk: () => clipboardSize() > 0,
			recordingOn: () => diagnosticsEnabled(),
			hasInkSelection: () => !this.selection.isEmpty,
			canInsertBlock: () => noteBlockInsert?.can(this.view.state.field(editorInfoField, false)) ?? false,
			...noteSelectionColour(this),
			mouseInkOn: () => mouseInkEnabled(),
			armMouseInkQuietly: () => armMouseInkQuietlyEverywhere(),
			disarmMouseInkQuietly: () => releaseMouseInkQuietlyEverywhere(),
			toast: (message) => {
				new Notice(message);
			},
			paletteFor: (tool) => colorsFor(tool as InkTool),
			pickColor: (name, hex) => pickStripColor(name, hex),
			presetsFor: (tool) => inkPresetsFor(tool as InkTool),
			applyPreset: (tool, index) => applyInkPreset(tool as InkTool, index),
			starPreset: (tool) => starInkPreset(tool as InkTool),
			forgetPreset: (tool, index) => forgetInkPreset(tool as InkTool, index),
			inkSizeMult: (tool) => getInkSizeMult(tool as InkTool),
			setInkSizeMult: (tool, mult, commit) => {
				setInkSizeMult(tool as InkTool, mult);
				if (commit) persistInkSize?.(tool as InkTool, getInkSizeMult(tool as InkTool));
			},
			setEditorFocus: (focused) => {
				if (focused) noteTyping(this.container);
				setKeyboardFocus(this.view, focused);
			},
			penInksHere: () => penInkEnabled(),
			fingerInkAvailable: () => Platform.isIosApp && Platform.isPhone,
			prepareFingerInk: () => this.prepareFingerInk(),
			hasTouch: () => deviceHasTouch(),
		});
		this.applyToolbarCorner();
	}

	function releaseBackings(this: InkOverlayPlugin): void {
		this.dropStandIn();
		this.dropExtentBuild();
		this.dropOverview();
		const ext = this.extentRaster;
		this.extentRaster = null;
		for (const c of [
			ext?.pen,
			ext?.hl,
			this.committedCanvas,
			this.wetCanvas,
			this.wetTileCanvas,
			this.tailCanvas,
			this.highlightCanvas,
			this.highlightWetCanvas,
		]) {
			if (!c) continue;
			c.width = 0;
			c.height = 0;
		}
		this.attachedLayer?.release();
	}

	function watchBackingRestore(this: InkOverlayPlugin): void {
		this.unwatchBackingRestore();
		const fn = (): void => {
			this.backingRestored = true;
			this.askRestorePass();
		};
		const layer = this.attachedLayer;
		const canvases = [
			this.highlightCanvas,
			this.highlightWetCanvas,
			this.committedCanvas,
			this.wetCanvas,
			this.wetTileCanvas,
			this.tailCanvas,
			layer?.pen,
			layer?.hl,
		].filter((c): c is HTMLCanvasElement => !!c);
		for (const c of canvases) c.addEventListener("contextrestored", fn);
		this.backingRestoreWatch = { fn, canvases };
	}

	function askRestorePass(this: InkOverlayPlugin): void {
		if (this.backingRestoreRaf) return;
		this.backingRestoreRaf = this.winRef.requestAnimationFrame(() => {
			this.backingRestoreRaf = 0;
			if (this.retiring || !this.container) return;
			this.handleResize();
		});
	}

	function unwatchBackingRestore(this: InkOverlayPlugin): void {
		const watch = this.backingRestoreWatch;
		this.backingRestoreWatch = null;
		this.backingRestored = false;
		if (this.backingRestoreRaf) {
			this.winRef.cancelAnimationFrame(this.backingRestoreRaf);
			this.backingRestoreRaf = 0;
		}
		if (!watch) return;
		for (const c of watch.canvases) c.removeEventListener("contextrestored", watch.fn);
	}

	function dropRestoredPictures(this: InkOverlayPlugin): void {
		this.dropStandIn();
		this.dropExtentBuild();
		const ext = this.extentRaster;
		this.extentRaster = null;
		if (ext) {
			if (this.heldRaster?.src.pen === ext.pen) this.takeDownHeldRaster();
			for (const c of [ext.pen, ext.hl]) {
				if (!c) continue;
				c.width = 0;
				c.height = 0;
			}
		}
		this.dropOverview();
		const snap = this.spaceSnapshot;
		if (snap?.canvas) {
			snap.canvas.width = 0;
			snap.canvas.height = 0;
			snap.canvas = null;
		}
	}

	function unmount(this: InkOverlayPlugin): void {
		unmountPenOnlyGate(this);
		this.saveNoteCamera();
		this.leaveNoteZoom();
		this.retiring = true;
		this.endPreviewPaper("unmount");
		this.cancelOverscrollBounce();
		this.retirePanSettle("unmount");
		this.invalidateReloadBindings(this.lastPath, this.filePath());
		this.reloadCameraSettlement = null;
		if (diagnosticsEnabled() && this.undoIdentity) discardUndoTrace(this.undoIdentity);
		this.router?.settleHeldLift("view closed");
		if (this.builder || (this.blockContact && !this.erased?.length)) this.router?.finishActiveStroke();
		this.chromeMouseOff?.();
		this.chromeMouseOff = null;
		this.windowMoveWatchOff?.();
		this.windowMoveWatchOff = null;
		this.unloadWrapOff?.();
		this.unloadWrapOff = null;
		this.headKeysOff?.();
		this.headKeysOff = null;
		this.router?.dispose();
		this.router = null;
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		this.contentResizeObserver?.disconnect();
		this.contentResizeObserver = null;
		this.originLineObserver?.disconnect();
		this.originLineObserver = null;
		this.originLine = null;
		this.unwatchBackingRestore();
		this.attachedLayer?.release();
		this.attachedLayer?.clearSprites();
		if (this.scrollFn) {
			this.view.scrollDOM.removeEventListener("scroll", this.scrollFn);
			this.scrollFn = null;
		}
		if (this.shrinkIdleTimer !== null) {
			this.winRef.clearTimeout(this.shrinkIdleTimer);
			this.shrinkIdleTimer = null;
		}
		if (this.noteCameraRestTimer != null) {
			this.winRef.clearTimeout(this.noteCameraRestTimer);
			this.noteCameraRestTimer = null;
		}
		if (this.lineAnchorPassTimer > 0) {
			this.winRef.clearTimeout(this.lineAnchorPassTimer);
			this.lineAnchorPassTimer = 0;
		}
		this.forgetHeldReads();
		this.lineAnchorPassWaits = false;
		this.lineAnchorState?.detached();
		if (this.wheelFn) {
			this.view.scrollDOM.removeEventListener("wheel", this.wheelFn, { capture: true });
			this.wheelFn = null;
		}
		if (this.ctrlWheelFn) {
			this.view.scrollDOM.removeEventListener("wheel", this.ctrlWheelFn, { capture: true });
			this.ctrlWheelFn = null;
		}
		if (this.wheelZoomTimer !== 0) {
			this.winRef.clearTimeout(this.wheelZoomTimer);
			this.wheelZoomTimer = 0;
		}
		this.dropExtentBuild();
		this.dropOverview();
		this.dropStandIn();
		this.wheelZoomRun.cancel();
		this.unwatchResolution();
		this.offInkChanged?.();
		this.offInkChanged = null;
		this.offCanvasOverride?.();
		this.offCanvasOverride = null;
		this.lastExtentInputs = null;
		this.cameraOriginY = null;
		setHitProbeContext(null, this.view.dom);
		this.spacer?.remove();
		this.spacer = null;
		this.spacerLeft = Number.NaN;
		this.spacerTop = Number.NaN;
		this.dropLeftReserve();
		this.removeGridPaperBox();
		this.removePageGuideBox();
		this.stopPaperKindWatch();
		this.view.scrollDOM.classList.remove("handwriting-hscroll");
		this.metadataObserver?.disconnect();
		this.metadataObserver = null;
		if (this.pageClassHost) clearMetadataVisibility(this.pageClassHost);
		this.pageClassHost?.classList.remove("handwriting-page");
		this.pageClassHost = null;
		this.restoreScrollableAxis();
		this.axisChecked = false;
		this.lastReach = null;
		if (this.scrollPositionPatched) {
			this.view.scrollDOM.setCssStyles({ position: "" });
			this.scrollPositionPatched = false;
		}
		this.clearHoverWatchdog();
		this.stopFrameTicker();
		this.restorePinchLayers();
		this.takeDownHeldRaster();
		this.heldRasterClip = null;
		closeImages(this);
		if (this.container) this.releaseBackings();
		this.container?.remove();
		this.container = null;
		syncPenKeyboardHold(this.view.contentDOM);
		this.inkLayer = null;
		this.band = null;
		if (this.pinchGive) { if (this.pinchGive.raf !== 0) this.winRef.cancelAnimationFrame(this.pinchGive.raf); this.pinchGive = null; }
		if (this.pinchRaf !== 0) {
			this.winRef.cancelAnimationFrame(this.pinchRaf);
			this.pinchRaf = 0;
		}
		if (this.resizeOutOfUpdateRaf) { this.winRef.cancelAnimationFrame(this.resizeOutOfUpdateRaf); this.resizeOutOfUpdateRaf = 0; }
		this.releaseMeasures(true);
		this.clearDeferredRepaint();
		if (this.spaceFeedbackRaf != null) {
			this.winRef.cancelAnimationFrame(this.spaceFeedbackRaf);
			this.spaceFeedbackRaf = null;
		}
		if (this.selectionPreviewRaf != null) {
			this.winRef.cancelAnimationFrame(this.selectionPreviewRaf);
			this.selectionPreviewRaf = null;
		}
		this.pinchPending = null;
		this.restoreViewportLayout();
		this.releaseColumnHold();
		this.writeGutterTravel(1,true);
		unmountDocumentAnchor(this.view);
		this.pinchScaleNow = 1;
		this.zoomFloor = MIN_PINCH_SCALE;
		this.pinchRasterScale = 1;
		this.rasterColumnLocal = null;
		this.previewAnchorStale = false;
		this.pinchRefScale = null;
		this.pinchAnchor = null;
		this.pinchScrollAt = 0;
		this.builder = null;
		if (this.penCursorPinned) this.penCursorEl?.remove();
		this.penCursorEl = null;
		this.penCursorPinned = false;
		this.penCursorShown = false;
		this.penCursorClient = null;
		this.eraserEl = null;
		this.mobileTools?.destroy();
		this.mobileTools = null;
		this.noteZoomControls = destroyNoteZoomControls(this.noteZoomControls);
		this.resetGestureState();
		this.attachHoverOff(true);
		this.emptyNotice.forgetAll();
		if (this.hostPositionPatched) {
			this.view.dom.setCssStyles({ position: "" });
			this.hostPositionPatched = false;
		}
		if (this.chromeHostPatched) {
			this.chromeHostPatched.setCssStyles({ position: "" });
			this.chromeHostPatched = null;
		}
	}

	function windowMoved(this: InkOverlayPlugin, win: Window): void {
		this.router?.followWindow();
		followPenOnlyGate(this, win);
		if (this.penCursorPinned && this.penCursorEl) win.document.body.appendChild(this.penCursorEl);
	}

	function destroy(this: InkOverlayPlugin): void {
		if (!instances.delete(this)) return;
		this.destroyed = true;
		this.releasePenHold();
		this.unmount();
	}

	function saveNoteCamera(this: InkOverlayPlugin, reason: "rest" | "leave" = "leave"): void {
		const path = this.lastPath;
		if (reason === "leave" && this.container && !this.canvasMode) {
			this.sidewaysView = null;
			releaseZoomRoom(this, path, true);
		}
		if (!path || !this.container || this.noteCameraRestore || this.inkOpening?.short) return;
		const over = this.pinchScaleNow > MAX_PINCH_SCALE;
		if ((this.pinchPreview || this.scaleGeometryValid === false) && !(reason === "leave" && over)) return;
		const scroller = this.view.scrollDOM;
		if (scroller.clientHeight === 0 && !over) return;
		const bounds = regularPanBounds(this, this.pinchScaleNow, path);
		const left = bounds ? (bounds.left - bounds.x(this.viewportPan.x)) / bounds.scale : scroller.scrollLeft;
		const top = bounds ? (bounds.top - bounds.y(this.viewportPan.y)) / bounds.scale : scroller.scrollTop;
		const zoom = Math.min(MAX_PINCH_SCALE, this.pinchScaleNow), file = this.lastFile;
		if (file && typeof file === "object") {
			const gap = bounds ? Math.min(bounds.gy, top * bounds.scale - (bounds.farY - bounds.gy)) : 0;
			if (gap > 0) bottomGaps.set(file, { zoom, left, top, gap, room: surfaceExtents.get(path).y });
			else bottomGaps.delete(file);
		}
		noteCameras.save(path, { zoom, left, top });
	}

	function noteCameraMoved(this: InkOverlayPlugin): void {
		if (this.noteCameraRestore && !this.canvasMode &&
			(this.pinchScaleNow !== 1 || this.view.scrollDOM.scrollLeft !== 0 || this.view.scrollDOM.scrollTop !== 0)) {
			this.noteCameraRestore = null;
			this.restoreWhenSized = false;
		}
		this.noteCameraMovedAt = Date.now();
		if (this.noteCameraRestTimer != null) return;
		const check = () => {
			const quiet = Date.now() - (this.noteCameraMovedAt ?? 0);
			if (quiet < NOTE_CAMERA_REST_MS) {
				this.noteCameraRestTimer = this.winRef.setTimeout(check, NOTE_CAMERA_REST_MS - quiet);
				return;
			}
			this.noteCameraRestTimer = null;
			this.saveNoteCamera("rest");
		};
		this.noteCameraRestTimer = this.winRef.setTimeout(check, NOTE_CAMERA_REST_MS);
	}

	function armNoteCameraRestore(this: InkOverlayPlugin, path: string | null): void {
		this.restoreWhenSized = false;
		this.noteCameraRestore = path !== null && noteCameras.get(path) !== null ? path : null;
		if (this.noteCameraRestore === null) return;
		const file = this.lastFile, container = this.container;
		this.view.requestMeasure({ key: this.noteCameraMeasure, read: () => null, write: () => {
			const target = container === this.container && file === this.lastFile && this.noteCameraRestore;
			traceCameraRestore("measure", target ? this.restoreNoteCamera(target) : "skipped");
		} });
	}

	function restoreNoteCamera(this: InkOverlayPlugin, path: string): CameraRestoreOutcome {
		if (this.noteCameraRestore !== path || this.filePath() !== path || !this.container || this.retiring) return "skipped";
		if (this.pinchRefScale != null || this.wheelZoomRun?.isLive || this.mode === "pan" || this.frame.locked || this.router?.assistEngaged) {
			this.noteCameraRestore = null;
			return "skipped";
		}
		if (this.inkOpening) {
			const recordPath = inlineInk.pathForHistoryIdentity(this.inkOpening.identity);
			if ((recordPath && recordPath !== path) || this.inkOpening.file !== this.currentFile()) return "skipped";
		}
		const camera = noteCameras.get(path);
		const scroller = this.view.scrollDOM;
		if (!camera || this.pinchScaleNow !== 1 || scroller.scrollLeft !== 0 || scroller.scrollTop !== 0) {
			this.noteCameraRestore = null;
			return !camera ? "dropped: no camera" : this.pinchScaleNow !== 1 ? "dropped: zoomed already" : "dropped: scrolled already";
		}
		if (!this.noteZoomOn() && camera.zoom !== 1) {
			this.noteCameraRestore = null;
			return "dropped: canvas off, zoomed camera";
		}
		const left = this.canvasMode ? Math.max(0, camera.left) : camera.left;
		const top = this.canvasMode ? Math.max(0, camera.top) : camera.top;
		const file = this.lastFile;
		const edge = !this.canvasMode && file && typeof file === "object" ? bottomGaps.get(file) : null;
		const target = edge && edge.zoom === camera.zoom && edge.left === left && edge.top === top
			? { left, top, get bottomGap() { return surfaceExtents.get(path).y === edge.room ? edge.gap : undefined; } } : { left, top };
		if (!this.commitCameraScale(camera.zoom, target, undefined, false, true, true)) {
			this.restoreWhenSized = true;
			return "refused";
		}
		this.restoreWhenSized = false;
		this.noteCameraRestore = null;
		if (this.inkOpening && !this.canvasMode && camera.zoom !== 1 && !inlineInk.isLoaded(path) &&
			Math.abs((top - scroller.scrollTop) * this.cssScale + this.panY()) > 1)
			this.inkOpening.short = { zoom: camera.zoom, left, top };
		return "restored";
	}

function onBlockLockButton(target: EventTarget | null): boolean {
	const closest = (target as { closest?: (selector: string) => unknown } | null)?.closest;
	return typeof closest === "function" && !!closest.call(target, "button.handwriting-block-lock");
}

export function noteSelectionColour(
	overlay: InkOverlayPlugin
): Pick<MobileToolsHost, "strokeSelected" | "recolourSelected" | "inkGestureLive" | "canCopyInkSelection"> {
	return {
		canCopyInkSelection: () => overlay.hasSelection && !overlay.selection.imageIds.length,
		strokeSelected: () => overlay.selection.strokeIds.length > 0,
		recolourSelected: (tool, hex) => overlay.recolourInk(overlay.selection.strokeIds, tool as InkTool, hex),
		inkGestureLive: () =>
			overlay.builder != null ||
			overlay.dragTotal != null ||
			overlay.lassoPts.length > 0 ||
			overlay.spaceSnapshot != null ||
			overlay.spaceLineY != null,
	};
}

export function installLifecycle(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		mount,
		loadInk,
		adoptStoredFontRef,
		releaseHeldFontRef,
		updateHandwritingPageClass,
		ensurePenTools,
		prepareFingerInk,
		ensurePenToolsInner,
		penToolsWanted,
		releaseBackings,
		watchBackingRestore,
		askRestorePass,
		unwatchBackingRestore,
		dropRestoredPictures,
		unmount,
		windowMoved,
		destroy,
		saveNoteCamera,
		noteCameraMoved,
		armNoteCameraRestore,
		restoreNoteCamera,
	});
}
