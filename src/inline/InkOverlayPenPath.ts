import { Platform } from "obsidian";
import { CameraState, screenToWorld } from "../camera/coordinates";
import { contentOrigin } from "./ContentOrigin";
import { anchorPaddingTop, anchorTop } from "./DocumentTop";
import { cameraOriginYLayout, documentAnchorLadder, impliedDocumentTop, rungIndexFor } from "./DocumentAnchor";
import { penContactIntent, tipMode } from "./TipMode";
import { penOnlyMarginPan, textLinesBox } from "./PenOnlyTouch";
import { stripPenDown, stripPenUp } from "./StripPenChrome";
import { markPenHardwareSeen, markPenSeen } from "./PenToolsMode";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { tr } from "./InlinePenRouterTrace";
import { DEFAULT_PEN, EXP7_PEN, HIGHLIGHTER_ALPHA, HIGHLIGHTER_PEN } from "../ink/PenStyle";
import { getInkColorHex } from "../ink/InkColor";
import { InkStroke } from "../ink/Stroke";
import { coarseGridFor, StrokeBuilder } from "../ink/StrokeBuilder";
import { fitStrokeAtLift } from "../ink/FitAtLift";
import { inkShapingEnabled } from "../ink/InkShape";
import { type StrokeWidthMode, strokeWidthPolicy } from "../ink/StrokeWidth";
import { drawStroke } from "../ink/StrokeRenderer";
import type { MouseTrail } from "../input/MouseTrail";
import { flooredHalfWidth } from "../ink/WidthFloor";
import { PenSample, stillTap } from "../input/PointerRouter";
import { SnapPreview, SnapPreviewCanvas } from "./SnapPreview";
import { scaleStroke, translateStroke } from "../objects/Selection";
import { eraseRemovalIndices, snapHistoryOps, type InkOp } from "./InkHistory";
import { adaptiveCaps, BROWSER_GUESS_MIN_REAL, buildTail, correctionError, EINK_CAPS, glassCaps } from "../ink/Prediction";
import { tracePredFirstMoves } from "../diag/PredictionFirstMovesRow";
import { presentLagMs, recordPresentAge } from "../ink/LatencyEstimate";
import { predictionEinkOn, predictionEnabled } from "./StrokePrediction";
import { handoffFinishedStroke } from "./StrokeHandoff";
import { focusClaimedPenEditor } from "./InlineFocus";
import { normalizeInlinePenPressure } from "./PenPressure";
import { observeStrokeMax, strokeGain } from "../ink/PressureGain";
import { DWELL_MS } from "../ink/ShapeSnap";
import { snapTry } from "../diag/SnapTryRow";
import { noteToVisual, visualToNote } from "./ZoomScale";
import { isPenProbeEnabled, noteProbeStroke } from "./PenProbe";
import { scrollProbePenDown } from "./ScrollProbe";
import { installMethods } from "./InstallMethods";
import { eraserWholeStrokes, getInkSizeMult, inlineTool, scribbleEraseOn, shapeSnapOn } from "./InkOverlayToolState";
import { autoAttachLifted } from "./AutoAttach";
import { scribbleEraseTargets } from "../ink/ScribbleErase";
import { removeSelectedInlineStrokes } from "./InlineSelectionDelete";
import { refuseCopyInput } from "./InlineInkStorePersist";
import { committedFloorFor, inlineInk, metrics, PRED_HISTORY, type InkOverlayPlugin } from "./InkOverlay";
import { inkWritten } from "./EarlyInk";
import { washedStripEnd } from "./InkOverlayPenSupport";
import { contactBegins, contactEnds, onLayer, rowLetGo, rowShift } from "./PageUnderPen";
import { unownedStrokeNames } from "./NoteRename";
import { handleInput } from "./LassoTransform";
import { rebaseSelectionTouch, takeSelectionClaimAnchor } from "./InlinePenRouterInput";
import { drawWithRides, eraseRides } from "../images/NoteImageAttach";
import { imageContact } from "../images/NoteImageSelection";
import { tracePenContact } from "../diag/InkActionRows";
import { blockAt, blockFrames, blockLockAt, BlockLockPress, landedOnStrip } from "../blocks/BlockHits";
import { BlockLassoContact } from "../blocks/BlockLassoContact";
import { BlockPenContact } from "../blocks/BlockPenContact";
import { EraserBlocks } from "../blocks/EraserBlocks";
import { blockLassoDown, blockLassoUp, blockSelection, penInBlock, penOnNote } from "./InkOverlayBlockLasso";

const camerasBeforePenDown = new WeakMap<InkOverlayPlugin, Readonly<CameraState>>();
export function keepCameraBeforePenDown(o: InkOverlayPlugin): void {
	camerasBeforePenDown.set(o, o.camera.snapshot);
}

function selectionClaimAfterHook(o: InkOverlayPlugin, sample: PenSample): { landing: PenSample; shift: { x: number; y: number } } | null {
	const anchor = takeSelectionClaimAnchor(o.router);
	const before = camerasBeforePenDown.get(o);
	if (!anchor || !before) return null;
	const now = o.camera.snapshot;
	if (!anchor.settled && now.x === before.x && now.y === before.y && now.zoom === before.zoom) return null;
	const w = screenToWorld(before, sample.x, sample.y);
	const s = o.camera.worldToScreen(w.x, w.y);
	const a = o.camera.screenToWorld(anchor.at.x, anchor.at.y);
	return { landing: { ...sample, x: s.x, y: s.y }, shift: { x: a.x - w.x, y: a.y - w.y } };
}

export function selectionTouchAfterSettle(o: InkOverlayPlugin, before: Readonly<CameraState>): void {
	const now = o.camera.snapshot;
	if (now.x === before.x && now.y === before.y && now.zoom === before.zoom) return;
	rebaseSelectionTouch(o.router, (s) => {
		const w = screenToWorld(before, s.x, s.y);
		const p = o.camera.worldToScreen(w.x, w.y);
		return { ...s, x: p.x, y: p.y };
	});
}

function shiftSelectionGrab(o: InkOverlayPlugin, d: { x: number; y: number }): void {
	if (o.dragFrom) o.dragFrom = { x: o.dragFrom.x + d.x, y: o.dragFrom.y + d.y };
	const t = o.spaceSnapshot?.transform;
	if (t) t.gesture = { ...t.gesture, from: { x: t.gesture.from.x + d.x, y: t.gesture.from.y + d.y } };
}

interface PageContact {
	left: number; top: number; right: number; bottom: number;
	landed?: { layer: number; bottom: number };
	trail?: MouseTrail;
	ended: boolean;
}

function onPage(b: PageContact, s: Pick<PenSample, "x" | "y">): boolean {
	return s.x >= b.left && s.x <= b.right && s.y >= b.top && s.y <= b.bottom;
}

function throughEdge(b: PageContact, samples: PenSample[]): PenSample[] {
	if (b.ended) return [];
	for (let i = 0; i < samples.length; i++) {
		const s = samples[i]!;
		if (onPage(b, s)) continue;
		b.ended = true;
		return samples.slice(0, i);
	}
	return samples;
}

function shapeFits(b: PageContact | undefined, cam: CameraState, stroke: InkStroke): boolean {
	if (!b) return true;
	return stroke.points.every(p => onPage(b, { x: (p.x - cam.x) * cam.zoom, y: (p.y - cam.y) * cam.zoom }));
}

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		pageContact?: PageContact;
		outsidePage?: boolean;
		penDown(sample: PenSample, ev: PointerEvent): void;
		beginSnapPreview(sample: Pick<PenSample, "x" | "y">, ev: PointerEvent): void;
		clearSnapPreview(): void;
		snapSealed?: boolean;
		blockContact?: BlockPenContact | BlockLassoContact | BlockLockPress | null;
		eraserBlocks?: EraserBlocks | null;
		penRaw(samples: PenSample[], ev: PointerEvent): void;
		planPredictedTail(ev: PointerEvent, cam: CameraState): { fromX: number; fromY: number; points: readonly PenSample[]; lineWidthPx: number } | null;
		schedulePresentProbe(newestTs: number): void;
		freshFrame(): { x: number; y: number } | null;
		anchorCameraY(overlayTop: number): { layout: number; rung: number; impliedTop: number } | null;
		recordPenDownState(sample: PenSample): void;
		gainedPressure(raw: number): number;
		penUp(ev?: PointerEvent): void;
		endPenGesture(ev?: PointerEvent): void;
		visibleBandArea(band: HTMLElement): { left: number; top: number; width: number; height: number };
	}
}

	function penDown(this: InkOverlayPlugin, sample: PenSample, ev: PointerEvent): void {
		this.viewportGeneration++;
		this.clearSnapPreview();
		this.snapSealed = false;
		const button = blockLockAt(this.view, ev.clientX, ev.clientY, () => imageContact(this, inlineInk, sample));
		const lockHit = button && penContactIntent(ev.buttons, ev.button, tipMode()) === "erase" ? null : button;
		this.pageContact = undefined;
		this.outsidePage = false;
		let outsideNote = false;
		if (!this.canvasMode && this.pinchScaleNow !== 1 && this.viewportLayout && !lockHit?.lock &&
			penContactIntent(ev.buttons, ev.button, tipMode()) === "ink") {
			const page = this.regularPage;
			const r = page?.el.getBoundingClientRect(), k = this.cssScale;
			const style = inlineTool === "highlighter" ? HIGHLIGHTER_PEN : DEFAULT_PEN;
			const profile = inlineTool === "pen" && ev.pointerType !== "touch" ? EXP7_PEN : style;
			const width = style.baseWidth * getInkSizeMult(inlineTool);
			const radius = flooredHalfWidth(width * profile.maxWidthFactor / 2, this.committedBacking ?? this.dpr, this.dpr) * this.fontZoom;
			const inset = radius * k;
			if (!page || page.path !== this.filePath() || !r || !(r.width > 0 && r.height > 0 && k > 0) ||
				!(inset > 0) || ev.clientX - inset < r.left || ev.clientX + inset > r.right ||
				ev.clientY - inset < r.top || ev.clientY + inset > r.bottom) {
				outsideNote = true;
				if (!penOnlyMarginPan(false, ev.pointerType, ev.clientX, () => textLinesBox(this.view.contentDOM), this) &&
					!blockAt(this.view, ev.clientX, ev.clientY) && !blockSelection(this) &&
					this.selectionContactAt(this.camera.screenToWorld(sample.x, sample.y), handleInput(ev.pointerType)) === null) {
					const foot = page?.height ?? 0;
					if (ev.pointerType === "pen") markPenHardwareSeen();
					this.updateExtent();
					if (page && page.height > foot) this.penDown(sample, ev);
					else this.outsidePage = true;
					return;
				}
			} else {
				const x = sample.x - ev.clientX / k, y = sample.y - ev.clientY / k;
				this.pageContact = {
					left: x + r.left / k + radius, top: y + r.top / k + radius,
					right: x + r.right / k - radius, bottom: y + r.bottom / k - radius, ended: false,
				};
			}
		}
		if (ev.pointerType !== "touch") {
			focusClaimedPenEditor(this.view, Platform.isMobileApp || Boolean(lockHit?.lock));
		}
		this.concealPenCursor();
		this.penCursorClient = null;
		this.frame.end();
		this.syncCamera();
		this.router?.refreshRect();
		this.frame.begin();
		contactBegins(this, ev.clientY);
		if (isPenProbeEnabled()) this.captureProbeGeometry();
		this.recordPenDownState(sample);

		stripPenDown(this.mobileTools, this.noteZoomControls);

		this.mouseStroke = ev.pointerType === "mouse";
		this.fingerOnSelection = false;
		const note = this.view.state ? this.filePath() : null;
		if (note && refuseCopyInput(inlineInk, note)) {
			this.blockContact?.cancel();
			this.blockContact = null;
			this.builder = null;
			return;
		}
		if (lockHit?.lock) {
			this.blockContact?.cancel();
			this.blockContact = new BlockLockPress(lockHit, sample, ev, this.canvasMode && penOnlyMarginPan(true, ev.pointerType, ev.clientX, () => null, this));
			return;
		}
		penStart.call(this, sample, ev, outsideNote);
		holdsRow(this);
	}

	function holdsRow(o: InkOverlayPlugin): void {
		const c = o.blockContact;
		if (o.outsidePage || (c ? !(c instanceof BlockPenContact) : o.mode !== "ink" && o.mode !== "erase")) rowLetGo(o);
	}

	function startHeld(o: InkOverlayPlugin, held: BlockLockPress, ev: PointerEvent): void {
		held.hit.lock?.took?.();
		if (held.down.pointerType !== "touch") focusClaimedPenEditor(o.view, Platform.isMobileApp);
		o.blockContact = null;
		held.asLanded(() => penStart.call(o, held.sample, held.down, false));
		holdsRow(o);
		panOwnsView(o);
		traceContact(o, held.down);
		if (held.samples.length > 0) o.penRaw(held.samples, ev);
	}

	export function panOwnsView(o: InkOverlayPlugin): void {
		if (o.mode !== "pan" || o.canvasMode || !o.noteCameraRestore) return;
		o.noteCameraRestore = null;
		o.restoreWhenSized = false;
	}

	export function traceContact(o: InkOverlayPlugin, down: PointerEvent, what?: string): void {
		if (!diagnosticsEnabled()) return;
		const { clientX: x, clientY: y } = down, c = o.blockContact, button = blockLockAt(o.view, x, y);
		const took = what ?? (c instanceof BlockPenContact ? `block-${c.kind}` : c instanceof BlockLockPress ? "button-held" : c ? "block-lasso" :
			o.outsidePage || (o.mode === "ink" && !o.builder) ? "nothing" : `note-${o.mode}`);
		tracePenContact(took, button ? (button.pen ? "lock" : "bin") : "none", o.canvasMode, x, y, blockFrames(o.view));
	}

	function eraseUnder(o: InkOverlayPlugin, samples: readonly PenSample[]): void {
		if (o.mode !== "erase") return;
		if (!o.blockContact || o.eraseFrom.length > 0) for (const s of samples) o.eraseAt(onLayer(o, s));
		if (o.router?.rect) o.eraserBlocks?.move(samples, o.router.rect, o.cssScale, (s) => imageContact(o, inlineInk, onLayer(o, s)));
	}

	function penStart(this: InkOverlayPlugin, sample: PenSample, ev: PointerEvent, outsideNote: boolean): void {
		const onImage = imageContact(this, inlineInk, sample);
		let intent = penContactIntent(ev.buttons, ev.button, tipMode());
		let penOnlyPan = false;
		if (intent === "ink" && (landedOnStrip() ?? (penOnlyMarginPan(this.canvasMode, ev.pointerType, ev.clientX, () => textLinesBox(this.view.contentDOM), this) && (this.canvasMode || onImage || blockAt(this.view, ev.clientX, ev.clientY) === null)))) {
			intent = "pan";
			penOnlyPan = true;
		}
		const eraser = intent === "erase";
		const input = handleInput(ev.pointerType);
		const claimed = selectionClaimAfterHook(this, sample);
		const at = claimed ? claimed.landing : sample;
		this.blockContact?.cancel();
		this.blockContact = null;
		this.eraserBlocks?.cancel();
		this.eraserBlocks = null;
		const touch = ev.pointerType === "touch";
		const onSelection = touch && blockSelection(this) === null && (claimed !== null || this.selectionContactAt(this.camera.screenToWorld(at.x, at.y), input) !== null);
		if (!onImage && !onSelection && blockLassoDown(this, sample, at, ev, intent === "lasso", !eraser || touch, input)) return;
		if (!onImage && (intent === "ink" || (eraser && !touch)) && !onSelection) {
			const hit = blockAt(this.view, ev.clientX, ev.clientY);
			const contact = hit ? BlockPenContact.start(hit, sample, ev, this.cssScale, eraser) : null;
			if (contact) {
				if (this.selection.clear()) this.redrawSelectionUI();
				this.mode = "ink";
				this.builder = null;
				this.blockContact = contact;
				if (contact.kind === "erase") this.showEraserCursor(sample);
				penInBlock(this, hit!, sample, ev);
				if (contact.kind !== "erase") return;
			}
		}
		if (!touch && intent === "ink" && this.inkOpening) {
			const original = this.inkOpening.file as { path?: string } | null;
			const current = this.currentFile();
			if (original?.path && current != null && current !== original && this.filePath()) {
				this.frame.cancel();
				stripPenUp(this.mobileTools, this.noteZoomControls);
				this.outsidePage = true;
				return;
			}
		}
		if (!touch && (eraser || intent === "lasso")) {
			const path = this.filePath();
			const owner = this.inkOpening ? inlineInk.pathForHistoryIdentity(this.inkOpening.identity) : null;
			const stale = this.retiring || this.container === null ||
				(this.lastFile != null && this.lastFile !== this.currentFile()) ||
				(this.lastPath != null && this.lastPath !== path) || (owner !== null && owner !== path);
			if (stale && (eraser || (!claimed && !this.lassoActive && !this.dragTotal &&
				this.selectionContactAt(this.camera.screenToWorld(at.x, at.y), input) === null))) {
				if (this.blockContact) return;
				this.frame.cancel();
				stripPenUp(this.mobileTools, this.noteZoomControls);
				this.outsidePage = true;
				return;
			}
		}
		if (!this.blockContact && (intent === "ink" || intent === "erase" || intent === "lasso")) penOnNote(this);
		if (intent === "lasso") {
			this.mode = "lasso";
			this.fingerOnSelection = this.selectionContactAt(this.camera.screenToWorld(at.x, at.y), input) !== null && ev.pointerType === "touch";
			this.lassoDown(at, input);
			if (claimed) shiftSelectionGrab(this, claimed.shift);
			return;
		}
		const finger = ev.pointerType === "touch";
		if ((!eraser || finger) && this.selectionContactAt(this.camera.screenToWorld(at.x, at.y), input) !== null) {
			this.mode = "lasso";
			this.fingerOnSelection = finger;
			this.lassoDown(at, input);
			if (claimed) shiftSelectionGrab(this, claimed.shift);
			return;
		}
		if (eraser && finger) {
			this.mode = "lasso";
			return;
		}
		if (this.selection.clear()) this.redrawSelectionUI();
		if (eraser) {
			this.mode = "erase";
			this.erased = [];
			const here = this.filePath();
			this.eraseFrom = here ? [...inlineInk.strokes(here)] : [];
			this.eraseHistoryIdentity = here ? inlineInk.captureHistoryIdentity(here) : null;
			this.eraserBlocks = new EraserBlocks(this.view, this.blockContact?.pageId);
			if (this.eraseFrom.length === 0 && !this.blockContact) {
				this.sayIfPageEmpty(here, "erase");
			}
			this.eraseWhole = eraserWholeStrokes;
			metrics.begin("erase", performance.now(), this.tail?.resizeTotal);
			this.startFrameTicker();
			this.showEraserCursor(sample);
			eraseUnder(this, [sample]);
			return;
		}
		if (intent === "pan") {
			this.mode = "pan";
			this.frame.cancel();
			this.panLast = { x: ev.clientX, y: ev.clientY };
			this.penOnlyGlideStart(penOnlyPan, penOnlyPan && !this.canvasMode ? { x: ev.clientX, y: ev.clientY } : undefined);
			this.beginPanDragCursor();
			return;
		}
		if (intent === "space") {
			this.mode = "space";
			this.spaceDown(sample, ev);
			return;
		}
		if (outsideNote) {
			this.frame.cancel();
			stripPenUp(this.mobileTools, this.noteZoomControls);
			this.outsidePage = true;
			return;
		}
		this.mode = "ink";
		metrics.begin("ink", performance.now(), this.tail?.resizeTotal);
		this.startFrameTicker();
		const tool = inlineTool;
		this.activeStyle = tool === "highlighter" ? this.highlighterStyle : this.penStyle;
		this.activeStyle.baseWidth =
			(tool === "highlighter" ? HIGHLIGHTER_PEN.baseWidth : DEFAULT_PEN.baseWidth) *
			getInkSizeMult(tool);
		this.activeStyle.color = getInkColorHex(tool);
		const fromMouse = this.mouseStroke;
		const fromFinger = ev.pointerType === "touch";
		const widthMode: StrokeWidthMode | undefined = fromFinger ? "uniform" : undefined;
		const widthPolicy = strokeWidthPolicy(this.activeStyle, widthMode);
		this.activeStyle = widthPolicy.style;
		const b = this.pageContact;
		if (b && fromMouse && this.router?.mouseStrokeTrail) {
			b.trail = this.router.mouseStrokeTrail;
			this.router.mouseStrokeTrail = null;
		}
		if (ev.pointerType === "pen") markPenHardwareSeen();
		else if (ev.pointerType === "mouse") markPenSeen();
		this.ensurePenTools();
		stripPenDown(this.mobileTools, this.noteZoomControls);
		if (tool === "highlighter") this.allocateHighlightPair();
		else this.allocateWet();
		this.activeWet = tool === "highlighter" ? this.highlightWet : this.wet;
		this.dressTail(tool === "highlighter");
		this.wet.shape = widthPolicy.shapeWidth && !fromMouse;
		this.strokeGain = fromMouse || fromFinger ? 1 : strokeGain();
		this.strokeRawMax = 0;
		this.strokePenGesture = !fromMouse && !fromFinger;
		this.rawLastMoveT = sample.timestamp;
		this.rawLastMoveX = sample.x;
		this.rawLastMoveY = sample.y;
		this.predReal = [];
		this.predLastTail = [];
		this.builder = new StrokeBuilder(
			tool,
			this.activeStyle.color,
			this.activeStyle.baseWidth,
			undefined,
			fromMouse ? "mouse" : undefined,
			widthMode
		);
		const dpr = this.view?.dom?.ownerDocument?.defaultView?.devicePixelRatio || 1;
		this.builder.start(sample.timestamp, fromMouse ? undefined : coarseGridFor("note", ev.pointerType, dpr, dpr * this.scale));
		const w = this.camera.screenToWorld(sample.x, sample.y);
		const point = this.builder.add(
			w.x,
			w.y,
			this.gainedPressure(sample.pressure),
			sample.timestamp,
			sample.tiltX,
			sample.tiltY
		);
		if (point) {
			this.ribbonPressure = point.pressure;
			this.activeWet.beginStroke(point, this.activeStyle, tool === "highlighter", this.builder.resolvedPressureProfile);
			const contactHalfWidth = this.activeWet.contactHalfWidth(this.activeStyle, point.pressure);
			this.tail.clear();
			this.tail.prepareLive({
				cam: this.camera.snapshot, style: this.activeStyle,
				from: { x: point.x, y: point.y }, to: { x: point.x, y: point.y },
				pressure: point.pressure, hwWorld: contactHalfWidth,
			}, null);
			this.tail.drawHead(
				this.camera.snapshot,
				this.activeStyle,
				{ x: point.x, y: point.y },
				{ x: point.x, y: point.y },
				point.pressure,
				contactHalfWidth
			);
			this.probeSample(sample, ev, point, 1, true, "down");
		}
		this.beginSnapPreview(sample, ev);
		noteProbeStroke();
	}

	function beginSnapPreview(this: InkOverlayPlugin, sample: Pick<PenSample, "x" | "y">, ev: PointerEvent): void {
		this.clearSnapPreview();
		if (!shapeSnapOn || ev.pointerType !== "pen" || !this.strokePenGesture || !this.builder || !this.container) return;
		const builder = this.builder;
		const path = this.filePath();
		if (!path) return;
		const tool = inlineTool;
		const color = getInkColorHex(tool);
		const size = getInkSizeMult(tool);
		this.snapCanvas ??= new SnapPreviewCanvas();
		let backing: { key: string; value: number } | null = null;
		const backingFor = (cam: CameraState): number => {
			const key = `${cam.x},${cam.y},${cam.zoom},${this.cssWidth},${this.cssHeight},${this.cssScale},${this.pinchScaleNow},${this.dpr}`;
			if (backing?.key !== key) backing = { key, value: this.backingNow() };
			return backing.value;
		};
		const win = this.winRef;
		let lastShown: InkStroke | null = null;
		this.snapPreview = new SnapPreview({
			clock: this.winRef,
			valid: () => shapeSnapOn && this.builder === builder && this.strokePenGesture && this.mode === "ink" &&
				this.filePath() === path && !!this.container && inlineTool === tool &&
				getInkColorHex(tool) === color && getInkSizeMult(tool) === size,
			snapshot: () => builder.snapshotReleaseFiltered(),
			show: stroke => {
				if (!this.container) return false;
				const cam = this.camera.snapshot;
				if (!shapeFits(this.pageContact, cam, stroke)) {
					if (!lastShown) return false;
					stroke.points = lastShown.points;
					stroke.bbox = lastShown.bbox;
					return true;
				}
				const drawn = this.snapCanvas!.show(this.inkLayer ?? this.container, cam, stroke, this.cssWidth, this.cssHeight,
					backingFor(cam), committedFloorFor(this.committedBacking, this.dpr));
				lastShown = drawn ? stroke : null;
				return drawn;
			},
			hide: () => this.snapCanvas?.clear(),
			world: (x, y) => this.camera.screenToWorld(x, y),
			scale: () => this.cssScale,
			ended: () => { if (this.builder === builder) this.snapSealed = true; },
			frame: typeof win.requestAnimationFrame === "function"
				? { request: draw => win.requestAnimationFrame(() => draw()), cancel: id => win.cancelAnimationFrame(id) }
				: undefined,
		});
		this.snapPreview.start(sample.x, sample.y);
	}

	function clearSnapPreview(this: InkOverlayPlugin): void {
		this.snapPreview?.clear();
		this.snapPreview = null;
		this.snapCanvas?.clear();
	}

	export function drawLiveTip(o: InkOverlayPlugin, prediction: ReturnType<InkOverlayPlugin["planPredictedTail"]>): void {
		const cam = o.camera.snapshot;
		const head = o.activeWet.head();
		const contact = o.builder?.pointCount === 1 ? o.builder.lastPoint : undefined;
		const liveHead = contact ? {
			cam, style: o.activeStyle,
			from: { x: contact.x, y: contact.y }, to: { x: contact.x, y: contact.y },
			pressure: contact.pressure,
			hwWorld: o.activeWet.contactHalfWidth(o.activeStyle, contact.pressure),
		} : head ? {
			cam, style: o.activeStyle, from: head.from, to: head.to,
			pressure: head.pressure,
			hwWorld: o.activeWet.liveHalfWidth(o.activeStyle, head.pressure),
		} : null;
		o.tail.clear();
		o.tail.prepareLive(liveHead, prediction);
		if (liveHead) {
			o.tail.drawHead(
				cam,
				o.activeStyle,
				liveHead.from,
				liveHead.to,
				liveHead.pressure,
				liveHead.hwWorld
			);
		}
		if (prediction) o.tail.draw(prediction.fromX, prediction.fromY,
			prediction.points, o.activeStyle.color, prediction.lineWidthPx);
		const stripEnd = washedStripEnd(o);
		if (stripEnd) o.tail.cutDisc(cam, stripEnd, liveHead ?? undefined);
	}

	function penRaw(this: InkOverlayPlugin, samples: PenSample[], ev: PointerEvent): void {
		if (this.outsidePage) return;
		if (this.blockContact) {
			if (this.blockContact instanceof BlockLockPress) {
				if (!this.blockContact.holds(samples, this.cssScale, ev)) startHeld(this, this.blockContact, ev);
			} else if (this.blockContact instanceof BlockLassoContact) {
				this.blockContact.move(samples, ev.shiftKey);
				this.redrawSelectionUI();
			} else {
				this.blockContact.move(samples);
				eraseUnder(this, samples);
				const last = samples[samples.length - 1];
				if (last && this.blockContact.kind === "erase") this.showEraserCursor(onLayer(this, last));
			}
			return;
		}
		if (this.mode === "lasso") {
			this.lassoMove(samples, ev.shiftKey);
			const last = samples[samples.length - 1];
			if (last) this.showLassoCursor(last);
			return;
		}
		if (this.mode === "space") {
			this.spaceMove(samples);
			const last = samples[samples.length - 1];
			if (last) this.showSpaceCursor(last);
			return;
		}
		if (this.mode === "pan") {
			this.panMove(ev, samples);
			return;
		}
		if (this.mode === "erase") {
			eraseUnder(this, samples);
			const last = samples[samples.length - 1];
			if (last) this.showEraserCursor(last);
			return;
		}
		if (this.builder && this.pageContact) {
			const { trail } = this.pageContact;
			samples = throughEdge(this.pageContact, samples);
			if (trail) samples = samples.map(s => trail.push(s));
			if (this.pageContact.ended) {
				this.predLastTail = [];
				this.tail.clear();
			}
		}
		if (!this.builder || samples.length === 0) return;
		const t0 = performance.now();
		metrics.recordEvent("raw", samples.length, t0 - ev.timeStamp, true);
		const newest = samples[samples.length - 1]!;
		if (this.snapPreview?.holding && this.snapPreview.move(newest.x, newest.y)) {
			this.showSnapCursor(newest);
			this.tail.clear();
			return;
		}
		if (this.snapSealed) { this.showSnapCursor(newest); this.tail.clear(); return; }
		const cam = this.camera.snapshot;
		const drawStart = performance.now();
		let accepted = 0;
		let lastAccepted: { x: number; y: number } | undefined;
		for (const s of samples) {
			this.snapPreview?.move(s.x, s.y);
			if (Math.hypot(s.x - this.rawLastMoveX, s.y - this.rawLastMoveY) > visualToNote(4, this.cssScale)) {
				this.rawLastMoveT = s.timestamp;
				this.rawLastMoveX = s.x;
				this.rawLastMoveY = s.y;
			}
			const w = this.camera.screenToWorld(s.x, s.y);
			const point = this.builder.add(
				w.x,
				w.y,
				this.gainedPressure(s.pressure),
				s.timestamp,
				s.tiltX,
				s.tiltY
			);
			if (point) {
				this.ribbonPressure = point.pressure;
				this.activeWet.appendPoint(cam, this.activeStyle, point);
				lastAccepted = point;
				accepted++;
			}
		}
		const drawEnd = performance.now();
		const newestTs = samples[samples.length - 1]!.timestamp;
		metrics.recordAccepted(accepted);
		metrics.recordDraw(drawEnd - drawStart, drawEnd - newestTs);

		let prediction: ReturnType<InkOverlayPlugin["planPredictedTail"]> = null;
		if (predictionEnabled()) {
			this.predReal.push(...samples);
			if (this.predReal.length > PRED_HISTORY) {
				this.predReal.splice(0, this.predReal.length - PRED_HISTORY);
			}
			prediction = this.planPredictedTail(ev, cam);
		}
		drawLiveTip(this, prediction);
		if (isPenProbeEnabled()) {
			const newest = samples[samples.length - 1]!;
			this.probeSample(
				newest,
				ev,
				lastAccepted,
				samples.length,
				lastAccepted !== undefined,
				samples.length > 1 ? "coalesced" : "rawupdate"
			);
		}
		this.schedulePresentProbe(newestTs);
	}

	function planPredictedTail(this: InkOverlayPlugin, ev: PointerEvent, cam: CameraState):
		{ fromX: number; fromY: number; points: readonly PenSample[]; lineWidthPx: number } | null {
		const real = this.predReal;
		const newest = real[real.length - 1];
		if (!newest) return null;
		if (this.predLastTail.length > 0) {
			const err = correctionError(this.predLastTail, newest);
			if (err !== undefined) metrics.recordCorrection(err);
		}
		const offered = this.router?.predictedSamples(ev) ?? [];
		const mode = offered.length > 0 ? "chromium" : "extrap";
		const predicted = real.length < BROWSER_GUESS_MIN_REAL ? [] : offered;
		const caps = glassCaps(predictionEinkOn() ? EINK_CAPS : adaptiveCaps(presentLagMs()), this.cssScale);
		const result = buildTail(real, predicted, mode, caps);
		metrics.setPrediction("on", result.source, caps.maxHorizonMs);
		const points = this.pageContact ? throughEdge({ ...this.pageContact }, [...result.points]) : result.points;
		this.predLastTail = points;
		tracePredFirstMoves(this, real, offered, result.source === "chromium" ? result.points : [], this.cssScale);
		if (result.suppressed || points.length === 0) {
			metrics.recordTailSuppressed();
			return null;
		}
		metrics.recordTail(points.length, result.horizonMs, result.tipDistPx);
		return { fromX: newest.x, fromY: newest.y, points,
			lineWidthPx: this.activeWet.liveWidthPx(cam, this.activeStyle, this.ribbonPressure) };
	}

	function schedulePresentProbe(this: InkOverlayPlugin, newestTs: number): void {
		if (this.presentProbePending) return;
		this.presentProbePending = true;
		if (this.frameTicking) {
			this.presentProbeTs = newestTs;
			return;
		}
		this.winRef.requestAnimationFrame(() => {
			this.presentProbePending = false;
			const presentAge = performance.now() - newestTs;
			recordPresentAge(presentAge);
			metrics.recordPresent(presentAge);
		});
	}

	function freshFrame(this: InkOverlayPlugin): { x: number; y: number } | null {
		if (!this.container) return null;
		const overlay = this.container.getBoundingClientRect();
		const origin = contentOrigin(this.view.contentDOM);
		const contentLeft = this.resolveColumnLeft(this.unpanX(origin.left));
		const anchor = this.anchorCameraY(overlay.top);
		const documentTopPanned = anchor ? anchor.impliedTop : anchorTop(this.view, this.contentStyle?.paddingTop, this.cssScale);
		const layoutColumn = this.ownedColumnLayoutLeft(origin.line);
		return {
			x: (layoutColumn === null ? visualToNote(origin.left === null ? overlay.left - contentLeft : (overlay.left - origin.left) + this.panX(), this.scale) : (this.band!.left - layoutColumn) / this.fontZoom) - (this.rasterPan?.x ?? 0) / this.fontZoom,
			y: this.canonicalCameraY(anchor
				? anchor.layout / this.fontZoom - (this.rasterPan?.y ?? 0) / this.fontZoom
				: visualToNote((overlay.top - documentTopPanned) + this.panY(), this.scale) - (this.rasterPan?.y ?? 0) / this.fontZoom, false),
		};
	}

	function anchorCameraY(this: InkOverlayPlugin, overlayTop: number): { layout: number; rung: number; impliedTop: number } | null {
		if (this.anchorTopExactOnZoomHost(overlayTop)) return null;
		const held = documentAnchorLadder(this.view);
		if (!held) return null;
		const padding = anchorPaddingTop(this.view, this.contentStyle?.paddingTop, this.cssScale);
		if (padding === null) return null;
		const from = Number.isFinite(this.anchorCameraYLayout) ? this.anchorCameraYLayout : this.view.scrollDOM.scrollTop;
		const k = rungIndexFor(from, held.spacing, held.rungs.length);
		const rungTopLayout = k * held.spacing;
		const rungRectTop = held.rungs[k]!.getBoundingClientRect().top;
		const layout = cameraOriginYLayout(rungTopLayout, overlayTop, rungRectTop, this.panY(), this.cssScale, padding);
		if (layout === null) return null;
		return { layout, rung: k, impliedTop: impliedDocumentTop(rungTopLayout, rungRectTop, this.cssScale, padding) };
	}

	function recordPenDownState(this: InkOverlayPlugin, sample: PenSample): void {
		this.scrollsDuringStroke = 0;
		if (!diagnosticsEnabled()) return;
		const scroller = this.view.scrollDOM;
		const w = this.camera.screenToWorld(sample.x, sample.y);
		scrollProbePenDown({
			clientX: this.lastSyncRectLeft + noteToVisual(sample.x, this.cssScale),
			clientY: this.lastSyncRectTop + noteToVisual(sample.y, this.cssScale),
			noteX: w.x,
			noteY: w.y,
			scrollLeft: scroller.scrollLeft,
			scrollTop: scroller.scrollTop,
			rectLeft: this.lastSyncRectLeft,
			rectTop: this.lastSyncRectTop,
			cssW: this.cssWidth,
			cssH: this.cssHeight,
			camX: this.camera.x,
			camY: this.camera.y,
			scale: this.scale,
			spacerLeft: this.spacerLeft,
			spacerTop: this.spacerTop,
			axisPatched: this.axisGuard.patched,
			scrollWidth: scroller.scrollWidth,
			scrollHeight: scroller.scrollHeight,
			clientWidth: scroller.clientWidth,
			clientHeight: scroller.clientHeight,
		});
	}

	function gainedPressure(this: InkOverlayPlugin, raw: number): number {
		if (Number.isFinite(raw) && raw > this.strokeRawMax) this.strokeRawMax = raw;
		return normalizeInlinePenPressure(raw * this.strokeGain);
	}

	function penUp(this: InkOverlayPlugin, ev?: PointerEvent): void {
		if (this.outsidePage) {
			this.outsidePage = false;
			contactEnds(this);
			this.pageContact = undefined;
			if (this.pinchGive?.paused) this.resumePinchGive();
			this.retryCanvasOffReset();
			this.resumeStrandedPan();
			return;
		}
		if (
			this.mode === "lasso" &&
			this.fingerOnSelection &&
			(!ev || ev.type === "pointercancel") &&
			!this.pinPress &&
			!this.attachPress
		) {
			this.cancelFingerInkForPinch();
			return;
		}
		if (this.lastFile && !this.blockContact && this.currentFile() !== this.lastFile && this.filePath() !== this.lastPath) {
			this.cancelFingerInkForPinch();
			return;
		}
		const reserveBefore = this.leftReserveHeld > 0 ? this.leftReserveHeld : 0;
		this.endPenGesture(ev);
		contactEnds(this);
		this.pageContact = undefined;
		this.retryCanvasOffReset();
		this.resumeStrandedPan();
		if ((this.leftReserveHeld > 0 ? this.leftReserveHeld : 0) !== reserveBefore) {
			this.damage.addAll();
			this.repaint();
		}
	}

	function endPenGesture(this: InkOverlayPlugin, ev?: PointerEvent): void {
		const held = this.blockContact, lost = ev?.type === "lostpointercapture";
		if (ev && !lost && held instanceof BlockLockPress && !stillTap(0, 0, ev.timeStamp - held.sample.timestamp)) startHeld(this, held, ev);
		this.frame.end();
		this.retryCanvasOffReset();
		if (this.mode !== "ink") {
			this.releaseHeldFontRef();
			this.owedNoteMove = 0;
		}
		if (this.bandSyncDeferred) {
			this.bandSyncDeferred = false;
			this.scheduleRepaint("scroll");
		}
		if (!this.snapPreview?.holding) this.replayDeferredResize(true);
		if(this.viewportStyleDirty)this.scheduleViewportStyleRefresh();
		stripPenUp(this.mobileTools, this.noteZoomControls);
		if (this.pinchGive?.paused) this.resumePinchGive();
		const inBlocks: InkOp[] = [];
		if (this.blockContact) {
			const contact = this.blockContact;
			this.blockContact = null;
			this.router?.refreshRect();
			this.releaseHeldFontRef();
			this.owedNoteMove = 0;
			if (contact instanceof BlockLockPress) {
				contact.cancel();
				if (!ev || lost || ev.type === "pointercancel") return;
				traceContact(this, contact.down, "button-pressed");
				contact.press();
				return;
			}
			if (contact instanceof BlockLassoContact) {
				blockLassoUp(this, contact, ev);
				return;
			}
			if (contact.kind === "erase") this.hideEraserCursor();
			const op = contact.lift();
			if (this.mode !== "erase") {
				if (op) this.dispatchInk(op);
				return;
			}
			if (op) inBlocks.push(op);
		}
		if (this.mode === "pan") {
			this.mode = "ink";
			this.panLast = null;
			this.hidePenCursor();
			this.restoreReticleAfterPan(ev);
			this.updateExtent(true);
			this.penOnlyGlideEnd(ev);
			return;
		}
		if (this.mode === "space") {
			this.mode = "ink";
			this.clearSpaceFeedback(false);
			this.hideSpaceCursor();
			this.spaceUp();
			this.updateExtent(true);
			return;
		}
		if (this.mode === "lasso") {
			this.mode = "ink";
			this.hideLassoCursor();
			this.lassoUp(!ev || ev.type === "pointercancel", ev);
			this.updateExtent(true);
			return;
		}
		if (this.mode === "erase") {
			const note = this.filePath();
			if (note && inlineInk.isDuplicateLocked(note)) this.rollbackLiveGesture();
			this.mode = "ink";
			metrics.end(performance.now(), this.tail?.resizeTotal);
			this.stopFrameTicker();
			this.hideEraserCursor();
			inBlocks.push(...(this.eraserBlocks?.lift() ?? []));
			this.eraserBlocks = null;
			const erased = this.erased;
			const eraseFrom = this.eraseFrom;
			this.erased = [];
			this.eraseFrom = [];
			this.eraseHistoryIdentity = null;
			const path = this.filePath();
			if (erased.length === 0 || !path) {
				if (inBlocks.length > 0) this.dispatchInk(...inBlocks);
				return;
			}
			const inserted: InkStroke[] = [];
			const insertedAt: number[] = [];
			inlineInk.strokes(path).forEach((st, i) => {
				if (this.erasePieces.has(st.id)) {
					inserted.push(st);
					insertedAt.push(i);
				}
			});
			this.erasePieces.clear();
			const removed = erased.map((e) => e.stroke);
			const removedAt = eraseRemovalIndices(eraseFrom, erased);
			const rides = eraseRides(inlineInk, path, removed, inserted);
			inlineInk.save(path);
			this.dispatchInk({
				...rides,
				type: "replace",
				path,
				removed,
				removedAt,
				inserted,
				insertedAt,
			}, ...inBlocks);
			this.frontierCache.invalidate(path);
			let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
			for (const { stroke } of erased) {
				const b = this.lineAnchors.shownOf(stroke).bbox;
				x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
				x1 = Math.max(x1, b.x + b.width); y1 = Math.max(y1, b.y + b.height);
			}
			this.extentArmAsked = true;
			this.damage.addRect({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
			this.scheduleRepaint("partial");
			this.repaintPath(path);
			if (inlineInk.inkPresence(path) === "none") this.emptyNotice.claim(path, "erase");
			return;
		}
		metrics.end(performance.now(), this.tail?.resizeTotal);
		this.stopFrameTicker();
		const builder = this.builder;
		const wasPen = this.strokePenGesture;
		if (this.strokePenGesture) observeStrokeMax(this.strokeRawMax);
		if (builder && this.mouseStroke && ev?.type === "pointerup") {
			const raw = this.router?.sampleAt(ev);
			const at = raw && this.pageContact ? throughEdge(this.pageContact, [raw])[0] : raw;
			if (at) {
				const w = this.camera.screenToWorld(at.x, at.y);
				builder.add(w.x, w.y, this.gainedPressure(at.pressure), at.timestamp, at.tiltX, at.tiltY);
			}
		}
		if (builder && !this.mouseStroke && !this.snapPreview?.holding && !this.snapSealed) {
			builder.flushRaw();
		}
		let strokes = builder?.finishReleaseFiltered() ?? [];
		if (diagnosticsEnabled()) {
			tr(
				"stroke-end",
				ev ?? null,
				`stroke end: ev=${ev?.type ?? "(none)"} pointerType=${ev?.pointerType ?? "-"} pointerId=${ev?.pointerId ?? "-"} ` +
					`pressure=${ev ? ev.pressure : "-"} buttons=${ev ? ev.buttons : "-"} strokes this contact=${strokes.length}`
			);
		}
		const visibleSnap = this.snapPreview?.take(strokes) ?? null;
		this.clearSnapPreview();
		this.replayDeferredResize(true);
		this.oweNoteMoveAtLift();
		this.builder = null;
		this.strokePenGesture = false;
		let snapReplaced: InkStroke | null = null;
		let snapOffered: InkStroke | null = null;
		if (wasPen && visibleSnap && strokes.length === 1) {
			snapReplaced = strokes[0]!;
			strokes = [{ ...visibleSnap, createdAt: strokes[0]!.createdAt }];
		}
		const liftDpr = this.view?.dom?.ownerDocument?.defaultView?.devicePixelRatio || 1;
		const fitTol = wasPen && snapReplaced === null && inkShapingEnabled() && liftDpr * this.scale > 0
			? 1 / (liftDpr * this.scale)
			: 0;
		if (!wasPen && this.mouseStroke && shapeSnapOn && strokes.length === 1) {
			const clock = this.view?.dom?.ownerDocument?.defaultView?.performance ?? performance;
			const heldMs = clock.now() - this.rawLastMoveT;
			if (heldMs >= DWELL_MS) {
				const snapped = snapTry(strokes[0]!, true, "note mouse (offer)");
				if (snapped && shapeFits(this.pageContact, this.camera.snapshot, snapped)) {
					snapOffered = snapped;
				}
			}
		}
		const reframe = this.releaseHeldFontRef();
		if (reframe !== 1) {
			const moved = (s: InkStroke): InkStroke => {
				const copy = structuredClone(s);
				scaleStroke(copy, reframe);
				return copy;
			};
			strokes = strokes.map(moved);
			if (snapReplaced) snapReplaced = moved(snapReplaced);
			if (snapOffered) snapOffered = moved(snapOffered);
		}
		const owed = Number.isFinite(this.owedNoteMove) ? this.owedNoteMove : 0;
		const landed = this.camera?.snapshot, shift = rowShift(this, owed, reframe);
		this.owedNoteMove = 0;
		if (shift !== 0) {
			const shifted = (s: InkStroke): InkStroke => {
				const copy = structuredClone(s);
				translateStroke(copy, 0, shift);
				return copy;
			};
			strokes = strokes.map(shifted);
			if (snapReplaced) snapReplaced = shifted(snapReplaced);
			if (snapOffered) snapOffered = shifted(snapOffered);
			this.syncCamera();
		}
		const scribblePath =
			scribbleEraseOn && !snapReplaced && !snapOffered && strokes.length === 1 && strokes[0]!.tool === "pen" ? this.filePath() : null;
		const scribbled = scribblePath ? scribbleEraseTargets(strokes[0]!, this.noteStrokes(scribblePath)) : null;
		if (scribblePath && scribbled) {
			this.activeWet.clearStroke(this.cssWidth, this.cssHeight);
			this.tail.clear(this.cssWidth, this.cssHeight);
			this.tail.prepareLive(null, null);
			const op = removeSelectedInlineStrokes(inlineInk, scribblePath, scribbled);
			if (op) {
				this.dispatchInk(op);
				this.indexDirty = true;
				this.frontierCache.invalidate(scribblePath);
				this.updateHandwritingPageClass();
			}
			this.scheduleRepaint();
			this.repaintPath(scribblePath);
			if (op && inlineInk.inkPresence(scribblePath) === "none") this.emptyNotice.claim(scribblePath, "erase");
			return;
		}
		if (fitTol > 0) strokes = strokes.map((s) => {
			const fitted = fitStrokeAtLift(s, fitTol * reframe);
			return shapeFits(this.pageContact, shift === owed ? this.camera.snapshot : { ...landed, y: landed.y + shift }, fitted) ? fitted : s;
		});
		const stroke = strokes.at(-1);
		const unowned = stroke ? unownedStrokeNames(this, inlineInk) : null;
		if (unowned) inlineInk.keepSpare(unowned, strokes, inlineInk.fontRefPx(unowned[1]!), unowned[1]!);
		const path = stroke && !unowned ? this.filePath() : null;
		let wetPx = -1;
		let sample = { x: 0, y: 0, w: 0, h: 0, clippedPct: 0 };
		if (diagnosticsEnabled()) this.probeStrokeLayers();
		if (diagnosticsEnabled() && stroke && path) {
			sample = this.strokeScreenSample(stroke);
			wetPx = this.activeWet.countPainted(
				sample.x,
				sample.y,
				sample.w,
				sample.h,
				this.backingNow()
			);
		}
		if (!stroke || !path || inlineInk.isDuplicateLocked(path)) {
			this.activeWet.clearStroke(this.cssWidth, this.cssHeight);
			this.tail.clear(this.cssWidth, this.cssHeight);
			this.tail.prepareLive(null, null);
			this.highlightWetCanvas.setCssStyles({ opacity: String(HIGHLIGHTER_ALPHA) });
			return;
		}
		handoffFinishedStroke({
			store: () => {
				const extentHeld = this.extentHoldsStore(path);
				const ov = this.overviewBuild ?? this.overview, overviewHeld = !!ov && this.overviewHolds(ov, this.freeStrokes(path));
				this.anchorNewInk(path, strokes);
				if (snapReplaced && strokes[0]?.lineAnchor) this.lineAnchors.inherit(snapReplaced, strokes[0]);
				inlineInk.commitGesture(path, strokes);
				inkWritten(this, path, strokes);
				if (extentHeld) this.drawIntoExtent(path, strokes);
				if (overviewHeld) this.drawIntoOverview(path, strokes);
				this.indexDirty = true;
				this.updateHandwritingPageClass();
			},
			drawCommitted: () => {
				const paintCam = this.pinchPreview && this.lastPaintCam ? this.lastPaintCam : this.camera.snapshot;
				if (this.activeWet === this.highlightWet) {
					this.highlightWetCanvas.setCssStyles({ opacity: "0" });
				}
				for (const finished of strokes) {
					this.markCommittedPaint(finished.tool);
					drawStroke(
						this.committedCtxFor(finished.tool),
						paintCam,
						finished,
						undefined,
						true,
						undefined,
						committedFloorFor(this.committedBacking, this.dpr)
					);
				}
			},
			clearTransient: () => {
				this.activeWet.clearStroke(this.cssWidth, this.cssHeight);
				this.tail.clear(this.cssWidth, this.cssHeight);
				this.tail.prepareLive(null, null);
				if (this.activeWet === this.highlightWet) {
					this.highlightWetCanvas.setCssStyles({ opacity: String(HIGHLIGHTER_ALPHA) });
				}
			},
			publishHistory: () => {
				const prior = inlineInk.attachments(path);
				autoAttachLifted(this, path, strokes);
				if (snapReplaced) {
					const at = inlineInk.strokes(path).length - 1;
					for (const op of snapHistoryOps(path, snapReplaced, strokes, at)) {
						this.dispatchInk(op.type === "replace" ? drawWithRides(inlineInk, prior, op) : op);
					}
				} else {
					this.dispatchInk(drawWithRides(inlineInk, prior, { type: "add", path, strokes }));
				}
			},
		});
		if (snapOffered) this.offerSnapChip(path, stroke, snapOffered);
		if (diagnosticsEnabled()) this.recordCommitDiagnostics(stroke, path, wetPx, sample);
		this.scrollsDuringStroke = 0;
		const pad = 4;
		this.lastCommitNote = {
			x: stroke.bbox.x - pad,
			y: stroke.bbox.y - pad,
			w: stroke.bbox.width + pad * 2,
			h: stroke.bbox.height + pad * 2,
		};
		this.lastCommitPath = path;
		this.lastCommitId = stroke.id;
		this.lastCommitColor = stroke.color;
		this.lastCommitAt = performance.now();
		this.repaintPath(path);
		this.updateExtent(true);
		if (shift !== 0) {
			this.damage.addAll();
			this.repaint();
		}
	}

	function visibleBandArea(this: InkOverlayPlugin, band: HTMLElement): { left: number; top: number; width: number; height: number } {
		const whole = { left: 0, top: 0, width: this.cssWidth, height: this.cssHeight };
		const scroller = this.view.scrollDOM;
		const b = band.getBoundingClientRect(), s = scroller.getBoundingClientRect();
		const k = this.cssWidth > 0 ? b.width / this.cssWidth : 0;
		if (!(k > 0) || !(s.width > 0) || !(s.height > 0)) return whole;
		const sx = s.width / (scroller.offsetWidth || s.width), sy = s.height / (scroller.offsetHeight || s.height);
		const x0 = s.left + scroller.clientLeft * sx, y0 = s.top + scroller.clientTop * sy;
		const left = Math.max(0, (x0 - b.left) / k), top = Math.max(0, (y0 - b.top) / k);
		const right = Math.min(this.cssWidth, (x0 + scroller.clientWidth * sx - b.left) / k);
		const bottom = Math.min(this.cssHeight, (y0 + scroller.clientHeight * sy - b.top) / k);
		if (!(right > left) || !(bottom > top)) return whole;
		return { left, top, width: right - left, height: bottom - top };
	}

export function installPenPath(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		penDown,
		beginSnapPreview,
		clearSnapPreview,
		penRaw,
		planPredictedTail,
		schedulePresentProbe,
		freshFrame,
		anchorCameraY,
		recordPenDownState,
		gainedPressure,
		penUp,
		endPenGesture,
		visibleBandArea,
	});
}
