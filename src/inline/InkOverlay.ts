import { EditorView, ViewPlugin, type DOMEventHandlers } from "@codemirror/view";
import { EditorState, StateEffect, Prec, type Text, type SelectionRange } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import { Platform, editorInfoField } from "obsidian";
import { Camera } from "../camera/Camera";
import type { AttachedLayer } from "./InkOverlayAttachedLayer";
import type { CameraOriginY } from "./CameraOriginY";
import {
	InsertSpaceRows,
	type SpaceBoundary,
	type SpaceProtectedBlock,
} from "./InsertSpace";
import { MobileTools, NoteZoomControls } from "./MobileTools";


import { DEFAULT_PEN, HIGHLIGHTER_PEN, PenStyle } from "../ink/PenStyle";
import { Point2 } from "../ink/Smoothing";
import { BBox, InkStroke } from "../ink/Stroke";
import { LineAnchors, type LineSignature } from "./LineAnchor";
import { StrokeBuilder } from "../ink/StrokeBuilder";
import { TailRenderer } from "../ink/TailRenderer";
import { WetInkRenderer } from "../ink/WetInkRenderer";
import { PenSample } from "../input/PointerRouter";
import { SnapPreview, SnapPreviewCanvas } from "./SnapPreview";
import { SelectionModel } from "../objects/SelectionModel";
import {
	inkHistorySupport,
} from "./InkHistory";
import { SnapChip } from "./SnapChip";
import {
	InlineSelectionDeleteKeys,
} from "./InlineSelectionDelete";
import { StrokeFrame } from "./StrokeFrame";
import { Band } from "./ScrollBand";
import {
	frontmatterPropertyKeys,
} from "./MetadataVisibility";
import {
	committedFloorFor,
	enabled,
	inlineInk,
	instances,
	scrollExpansionEnabled,
	type GutterPanMode,
} from "./InkOverlayRegistry";
import {
	EmptyPageNoticeGate,
} from "./EmptyPageNotice";
import { ExtentInputs, FrontierCache } from "./FrontierCache";
import { DamageLedger } from "../ink/DamageLedger";
import { StrokeIndex } from "../ink/StrokeIndex";
import { MIN_PINCH_SCALE } from "./PinchScale";
import { WheelZoomRun, WHEEL_ZOOM_QUIET_MS } from "./WheelZoom";
import { installCursors } from "./InkOverlayCursors";
import { installLassoSpace } from "./InkOverlayLassoSpace";
import { installInkOverlayClipboard } from "./InkOverlayClipboard";
import { installPaperPinch } from "./InkOverlayPaperPinch";
import { installPanSettle } from "./InkOverlayPanSettle";
import { installInkOverlayViewportBox } from "./InkOverlayViewportBox";
import { installInkOverlayColumnMargin } from "./InkOverlayColumnMargin";
import { installDiagnostics } from "./InkOverlayDiagnostics";
import { installMeasureHold } from "./InkOverlayMeasureHold";
import { installLayout } from "./InkOverlayLayout";
import { installLifecycle } from "./InkOverlayLifecycle";
import { installKeys, pasteInView } from "./InkOverlayKeys";
import { installZoomApi } from "./InkOverlayZoomApi";
import { installPinch } from "./InkOverlayPinch";
import { installLineAnchors } from "./InkOverlayLineAnchors";
import { armWordTint, attachTargetExtension, attachedStrokeAtTap, narrowedTo, selectionChips, toggleAttach } from "./AttachDecoration";
import { openNoteLink } from "./NoteLinkTap";
import { isOpaqueAttachment } from "./InkAttachments";
import { installReload } from "./InkOverlayReload";
import { installGestureEnd } from "./InkOverlayGestureEnd";
import { installInkOps } from "./InkOverlayOps";
import { installErase } from "./InkOverlayErase";
import { installExtent } from "./InkOverlayExtent";
import { installOverview } from "./InkOverlayOverview";
import { installBand } from "./InkOverlayBand";
import { installPenSupport } from "./InkOverlayPenSupport";
import { linesTold } from "./ToldLines";
import { installPenPath, keepCameraBeforePenDown, selectionTouchAfterSettle } from "./InkOverlayPenPath";
import { holdKeyboardForEveryPen } from "./InlineFocus";
import { penInkEnabled } from "./PenInk";
import { penHardwareEverSeen } from "./PenToolsMode";
import { installInkOverlayCamera } from "./InkOverlayCamera";
import { installInkOverlayRepaint } from "./InkOverlayRepaint";
import {
	backingScale,
	rasterScale,
	visualToNote,
} from "./ZoomScale";
import { pressImage } from "../images/NoteImageMouse";
import { mouseInkEnabled } from "./MouseInk";
import { heightsKnown } from "./HeightsFollowScale";
import { padBBox, pointInBBox } from "../objects/Selection";
import { handleInput } from "./LassoTransform";
import { InlinePenRouter } from "./InlinePenRouter";
import {
	ScrollAxisGuard,
	ScrollExpansionDemand,
} from "./SurfaceExtent";
import { type PreviewPaperEnd } from "./PaperPan";

import { bumpCanvasReallocs, SCALE_EPSILON, SELECTION_GRAB_PAD, type MeasureHold, type PinchConstraintGeometry, type PinchConstraint, type PenMode } from "./InkOverlayConstants";
import { blockSelectionUnder, tapInText } from "./InkOverlayBlockLasso";
import { rowStays } from "./PageUnderPen";
import { slideWillWait } from "./SlideWaits";
import { blockLockAt } from "../blocks/BlockHits";
import { noteTyping } from "../images/NoteImageInput";
export { blockSelectionInNote, deleteBlockSelection, pasteIntoBlock } from "./InkOverlayBlockLasso";
export { PINCH_SCROLL_QUIET_MS, PAN_MIN_VISIBLE_PX, PAN_DRAG_SCALE_EPS, PAN_DRAG_FRAME_EPS, PAN_DRAG_WINDOW, PAN_FIT_SLACK_PX, PAN_SETTLE_ZOOM_BAND, EXTENT_RASTER_MAX_PX_DESKTOP, EXTENT_RASTER_MAX_PX_MOBILE, inkLookKey, EXTENT_PIECE_MS, EXTENT_PIECE_RETRY_MS, EXTENT_SCROLL_QUIET_MS, extentRasterFits, EXTENT_PAIR_FACTOR, STAND_IN_MIN_FACTOR, ZOOM_STAND_IN_ENABLED, standInFactorFits, extentPairFits, extentPairCapPx, OVERSCROLL_BOUNCE_MS, OVERSCROLL_BOUNCE_MIN_PX, OVERSCROLL_GIVE_PX, travelledEaseRoom, canvasReallocs, inkCanvasReallocs, bumpCanvasReallocs, SCALE_EPSILON, CONTENT_ORIGIN_EPSILON, PAPER_PROPERTIES, SELECTION_GRAB_PAD, INLINE_DESYNCHRONIZED, PRED_HISTORY } from "./InkOverlayConstants";
export type { CmMeasureRequest, MeasureHoldEntry, MeasureHold } from "./InkOverlayConstants";

const TAP_WORKS_SELECTOR = 'input[type="checkbox"], .task-list-item-checkbox, a, .cm-hmd-internal-link, .cm-link, .cm-url, .cm-hashtag, .internal-embed';

function tapWorksText(ev: PointerEvent | undefined): boolean {
	const target = ev?.target as { closest?: unknown } | null | undefined;
	if (!target || typeof target.closest !== "function") return false;
	return (target as Element).closest(TAP_WORKS_SELECTOR) !== null;
}


export const CAMERA_STILL_BACKING_PX = 0.1;

export type RasterCamera = { x: number; y: number; zoom: number };

export type RepaintAllSource = "first" | "zoom" | "camera" | "damage";

export function cameraWithin(
	px_: number, py: number, pz: number, cx: number, cy: number, cz: number, backing: number, px: number
): boolean {
	if (pz !== cz) return false;
	if (px_ === cx && py === cy) return true;
	const bar = backing > 0 && Number.isFinite(backing) && cz > 0 ? px / (backing * cz) : 0;
	return Math.abs(cx - px_) < bar && Math.abs(cy - py) < bar;
}

export function committedRepaintPlan(
	painted: RasterCamera | null, cam: RasterCamera, damage: "all" | BBox[], backing: number
): { work: "all" | BBox[]; sources: RepaintAllSource[]; painted: RasterCamera } {
	const sources: RepaintAllSource[] = [];
	let still = false;
	if (painted === null) sources.push("first");
	else if (painted.zoom !== cam.zoom) sources.push("zoom");
	else {
		still = cameraWithin(painted.x, painted.y, painted.zoom, cam.x, cam.y, cam.zoom, backing, CAMERA_STILL_BACKING_PX);
		if (!still) sources.push("camera");
	}
	if (damage === "all") sources.push("damage");
	const work = sources.length > 0 ? "all" : damage;
	const next = work !== "all" && still && painted ? painted : { x: cam.x, y: cam.y, zoom: cam.zoom };
	return { work, sources, painted: next };
}

export {
	inlineTool,
	getInkSizeMult,
	setInkSizeMult,
	getInlineTool,
	setInlineTool,
	getInlineEraserMode,
	setInlineEraserMode,
	getInlineLassoMode,
	setInlineLassoMode,
	getInlineSpaceMode,
	setInlineSpaceMode,
	tipModeHeld,
	releaseTipModes,
	getInlinePanMode,
	setInlinePanMode,
	inlineEraserRadiusPx,
	getEraserRadiusPx,
	setEraserRadiusPx,
	setPersistEraserRadius,
	getToolbarCorner,
	addStripSurface,
	setToolbarCorner,
	setPersistToolbarCorner,
	applyToolbarPlacement,
	setShapeSnap,
	setScribbleErase,
	setPenReticle,
	penReticleEnabled,
	setEraserWholeStrokes,
	getEraserWholeStrokes,
	persistEraserMode,
	setPersistEraserMode,
	persistEraserModeNow,
	pickStripColor,
	commitEraserRadius,
	persistInkSize,
	setPersistInkSize,
	applyInkSize,
} from "./InkOverlayToolState";

export type StandInMark = {
	x: number; y: number; zoom: number; backing: number; dpr: number; w: number; h: number; hlDeferred: boolean;
	strokes: readonly InkStroke[]; count: number; generation: number; shownMoves: number;
};

export type ShownInk = { box: BBox; cut: Set<string> };

export {
	enabled,
	inlineInk,
	instances,
	scrollExpansionEnabled,
	setScrollExpansionEnabled,
	setRegularNoteZoomEnabled,
	prepareFingerInkEverywhere,
	metrics,
	isInlineInkEnabled,
	setInlineInkEnabled,
	gutterPanMode,
	overlayForPath,
	overlayForActiveEditor,
	refreshPenToolsAll,
	endLiveStrokesEverywhere,
	refreshAllStrips,
	hidePenCursorsEverywhere,
	releaseMouseInkQuietlyEverywhere,
	peelInkEscapeFloor,
	peelInlineEscapeSelection,
	closeInlineInkDocument,
	bindInkEscapeWindow,
	armMouseInkQuietlyEverywhere,
	repaintAllInkOverlays,
	paperCssChangeAll,
	columnCssChangeAll,
	copyInlineInkMetrics,
	inkExternallyReloaded,
	inlineReloadBindings,
	inlineReloadCandidates,
	captureInlineReloadAdmission,
	copyInlineZoomReport,
	copyRegionCensus,
	copyPresentationReport,
	deleteAllInkOn,
	copyInlineSurfaceReport,
	copySelectionNotice,
	copySelectionNoticeIsRoutine,
	cutSelectionNotice,
	cutSelectionNoticeIsRoutine,
	committedFloorFor,
	onDeviceGrid,
} from "./InkOverlayRegistry";
export type {
	InlineReloadBinding,
	CutSelectionOutcome,
} from "./InkOverlayRegistry";

export class InkOverlayPlugin {
	view: EditorView;
	container: HTMLElement | null = null;
	committedCanvas!: HTMLCanvasElement;
	attachedLayer: AttachedLayer | null = null;
	wetCanvas!: HTMLCanvasElement;
	wetTileCanvas!: HTMLCanvasElement;
	tailCanvas!: HTMLCanvasElement;
	tailWashed = false;
	highlightCanvas!: HTMLCanvasElement;
	highlightWetCanvas!: HTMLCanvasElement;
	highlightPairDeferred = false;
	wetDeferred = false;
	wetReleaseOff = false;
	committedCtx!: CanvasRenderingContext2D;
	highlightCtx!: CanvasRenderingContext2D;
	wet!: WetInkRenderer;
	highlightWet!: WetInkRenderer;
	tail!: TailRenderer;
	router: InlinePenRouter | null = null;
	camera = new Camera();
	penStyle: PenStyle = { ...DEFAULT_PEN };
	highlighterStyle: PenStyle = { ...HIGHLIGHTER_PEN };
	activeWet!: WetInkRenderer;
	activeStyle: PenStyle = this.penStyle;
	builder: StrokeBuilder | null = null;
	strokeGain = 1;
	strokeRawMax = 0;
	ribbonPressure = 0;
	strokePenGesture = false;
	mouseStroke = false;
	fingerOnSelection = false;
	rawLastMoveT = 0;
	rawLastMoveX = 0;
	rawLastMoveY = 0;
	readonly snapChip = new SnapChip();
	snapPreview: SnapPreview | null = null;
	snapCanvas: SnapPreviewCanvas | null = null;

	mode: PenMode = "ink";
	erased: Array<{ stroke: InkStroke; index: number }> = [];
	erasePieces = new Set<string>();
	eraseFrom: InkStroke[] = [];
	eraseWhole = false;
	damage = new DamageLedger();
	strokeIndex = new StrokeIndex();
	indexDirty = true;
	lastPaintCam: { x: number; y: number; zoom: number } | null = null;
	paintedStrokeCount = -1;
	paintedPath: string | null = null;
	shownMoves = 0;
	shownSteps: { step: number; bound: number | null }[] = Array.from({ length: 16 }, () => ({ step: 0, bound: null }));
	paintedShownMoves = -1;
	paintedGeneration = -1;
	extentRaster: {
		path: string; pen: HTMLCanvasElement; hl: HTMLCanvasElement | null; kx: number; ky: number;
		cam0: { x: number; y: number; zoom: number }; at: { x: number; y: number; zoom: number };
		world: { x0: number; y0: number; x1: number; y1: number }; backing: number; dpr: number; look: number;
		strokes: readonly InkStroke[]; generation: number; count: number; shownMoves: number;
	} | null = null;
	extentMayBuild = false;
	extentArmAsked = false;
	tailShrinkQueued = false;
	extentBuild: {
		path: string; cam0: { x: number; y: number; zoom: number }; at: { x: number; y: number; zoom: number }; kx: number; ky: number;
		w: number; h: number; world: { x0: number; y0: number; x1: number; y1: number }; backing: number; dpr: number; look: number;
		floor: ReturnType<typeof committedFloorFor>; strokes: readonly InkStroke[]; count: number; generation: number; hasHl: boolean;
		pen: HTMLCanvasElement | null; hl: HTMLCanvasElement | null; next: number; timer: number; shownMoves: number;
	} | null = null;
	standIn: {
		path: string; pen: HTMLCanvasElement; hl: HTMLCanvasElement | null; at: { x: number; y: number; zoom: number }; backing: number;
		dpr: number; look: number; strokes: readonly InkStroke[]; count: number; generation: number; mark: StandInMark | null; shownMoves: number;
		store: readonly InkStroke[]; shows: ShownInk | null;
	} | null = null;
	inkShown: ShownInk | null = null;
	standInSnapshots = 0;
	standInDeferrals = 0;
	standInRetryTimer = 0;
	inQueuedFrame = false;
	lastScrollAskAt = -Infinity;
	bandCarriedThisFrame = false;
	originStyles = new WeakMap<Element, CSSStyleDeclaration>();
	retiring = false;
	selection = new SelectionModel();
	readonly selectionDeleteKeys = new InlineSelectionDeleteKeys(
		() => !this.selection.isEmpty,
		() => this.deleteSelectedInk()
	);
	editorPointerType: string | null = null;

	handleEditorPointerDown(event: PointerEvent): boolean {
		this.editorPointerType = event.pointerType;
		return false;
	}

	handleEditorMouseDown(event: MouseEvent): boolean {
		const pointerType = this.editorPointerType;
		this.editorPointerType = null;
		const mouse = pointerType === "mouse" && !(mouseInkEnabled() && penInkEnabled());
		if (mouse && pressImage(this, inlineInk, event)) return true;
		if (mouse) this.dissolveSelection();
		const plainPen = pointerType === "pen" && (!penInkEnabled() || this.scaleGeometryValid === false);
		if (mouse || plainPen) tapInText(this, event);
		if (event.button === 0 && (mouse || plainPen || pointerType === "touch")) noteTyping(this.container);
		armWordTint(this, mouse && event.detail === 2);
		return false;
	}

	tapReleasesSelection(sample: PenSample, ev: PointerEvent): boolean {
		if (ev && blockLockAt(this.view, ev.clientX, ev.clientY)?.lock) return false;
		tapInText(this, ev);
		const w = this.camera.screenToWorld(sample.x, sample.y);
		const bounds = this.selection.isEmpty ? null : this.selectionBounds();
		const input = handleInput("touch");
		if (bounds && this.attachButtonAt(w, input)) {
			const path = this.filePath();
			if (path && toggleAttach(this, inlineInk.attachments(path)) !== null) this.redrawSelectionUI();
			return true;
		}
		const pin = this.attachPinAt(w, input);
		if (pin) {
			const path = this.filePath(), a = path ? inlineInk.attachments(path).find((x) => x.id === pin.id) : undefined;
			if (a && !isOpaqueAttachment(a)) this.selection.selectExactly([...a.strokeIds]);
			this.redrawSelectionUI();
			this.refreshStrip();
			return true;
		}
		if (bounds && this.transformHandleAt(w, input) !== null) return false;
		const pad = visualToNote(SELECTION_GRAB_PAD, this.scale);
		const path = this.filePath(), list = path ? inlineInk.attachments(path) : [];
		if (path && list.length > 0) {
			const strokes = inlineInk.strokes(path);
			const hit = attachedStrokeAtTap(this, list, strokes, w.x, w.y, pad);
			if (hit?.link && openNoteLink(this, hit.link)) return true;
			const narrow = bounds ? narrowedTo(this, list, strokes, w.x, w.y, pad) : null;
			if (narrow || hit) {
				this.selection.selectExactly(narrow ?? [hit!.id]);
				if (!narrow) this.expandToAttachedGroups();
				this.redrawSelectionUI();
				this.refreshStrip();
				return true;
			}
		}
		if (bounds && pointInBBox(w.x, w.y, padBBox(bounds, pad))) return list.length > 0 && selectionChips(this, list).groupIds.length > 0 && !tapWorksText(ev);
		if (this.selection.isEmpty) return false;
		if (blockSelectionUnder(this, sample)) return false;
		this.dissolveSelection();
		return false;
	}
	lassoPts: Point2[] = [];
	lassoActive = false;
	dragFrom: { x: number; y: number } | null = null;
	dragTotal: { dx: number; dy: number; refused?: { dx: number; dy: number } } | null = null;
	dragBox: { box: BBox; size: number } | null = null;
	dragIds: string[] = [];
	dragHistoryIdentity: symbol | null = null;
	eraseHistoryIdentity: symbol | null = null;
	spaceLineY: number | null = null;
	spaceIds: string[] = [];
	spaceBounds: BBox | null = null;
	spacePlan: (SpaceBoundary & {doc: Text}) | null = null;
	spaceHistoryIdentity: symbol | null = null;
	spaceRowsCache = new InsertSpaceRows();
	spaceTextEnd: {doc:Text;pos:number;blocks:SpaceProtectedBlock[]} | null = null;
	spacePreview: {plan:SpaceBoundary;doc:Text;moving:string[];staying:string[];rows:ReturnType<InsertSpaceRows["get"]>} | null = null;
	spaceDrawList: {moving:string[];staying:string[];rows:ReturnType<InsertSpaceRows["get"]>;x:number;y:number;zoom:number;
		w:number;h:number;scale:number;items:{stroke:InkStroke;color:string}[]} | null = null;
	spaceHoverY: number | null = null;
	spaceFeedbackRaf: number | null = null;
	selectionPreviewRaf: number | null = null;
	spaceFeedbackKey: {hoverY:number;doc:Text;mode:string;rows:unknown;x:number;y:number;zoom:number;w:number;h:number;preview:unknown} | null = null;
	panLast: { x: number; y: number } | null = null;
	spaceFromY = 0;
	spaceTotalDy = 0;
	spaceRows: ReturnType<InsertSpaceRows["get"]> | null = null;
	spaceSteps: number[] = [];
	penCursorEl: HTMLElement | null = null;
	penCursorPinned = false;
	penCursorClient: PenSample | null = null;
	penCursorShown = false;
	mobileTools: MobileTools | null = null;
	noteZoomControls: NoteZoomControls | null = null;
	eraserEl: HTMLElement | null = null;

	cssWidth = 0;
	cssHeight = 0;
	dpr = 1;
	committedBacking: number | null = null;
	resizeObserver: ResizeObserver | null = null;
	contentResizeObserver: ResizeObserver | null = null;
	contentWidthSeen = -1;
	originLineObserver: ResizeObserver | null = null;
	originLine: Element | null = null;
	repaintQueued = false;
	inkPaintAwaitsMeasure = false;
	repaintScrollOnly = false;
	lastPurgeProbe = Number.NEGATIVE_INFINITY;
	presentProbePending = false;
	presentProbeTs: number | null = null;
	scrollFn: (() => void) | null = null;
	wheelFn: ((e: WheelEvent) => void) | null = null;
	ctrlWheelFn: ((e: WheelEvent) => void) | null = null;
	wheelZoomRun = new WheelZoomRun();
	canvasMode = scrollExpansionEnabled;
	offCanvasOverride: (() => void) | null = null;
	wheelZoomTimer = 0;
	hostPositionPatched = false;
	chromeHostPatched: HTMLElement | null = null;

	spacer: HTMLElement | null = null;
	spacerLeft = Number.NaN;
	spacerTop = Number.NaN;
	leftReserveHeld = 0;
	axisGuard = new ScrollAxisGuard();
	frontierCache = new FrontierCache();
	lineAnchorState: LineAnchors | null = null;
	get lineAnchors(): LineAnchors {
		return (this.lineAnchorState ??= new LineAnchors(() => this.lineLayout(), () => this.view?.hasFocus === true,
			() => this.lineOnScreen()));
	}
	readonly lineWindowMeasure = { key: {}, read: (): null => null, write: (): void => this.lineWindowMeasured() };
	readonly lineSignatureMeasure = {
		key: {},
		read: (view: EditorView): { sig: LineSignature; zoom: number } => ({ sig: this.readLineSignature(view), zoom: this.pinchScaleNow }),
		write: (read: { sig: LineSignature; zoom: number }): void => this.lineSignatureMeasured(read.sig, read.zoom),
	};
	pageInkX = 0;
	offInkChanged: (() => void) | null = null;
	lastExtentInputs: ExtentInputs | null = null;
	extentFrontierSeen = new Map<string, number>();
	shrinkStepped = new Map<string, number>();
	shrinkIdleTimer: number | null = null;
	shrinksSeen = new Map<string, number>();
	sidewaysView: { path: string; scrollLeft: number; clientWidth: number; originLeft: number; fontZoom: number } | null = null;
	bandFreeScrollWidth: number | null = null;
	bandContentHeight: number | null = null;
	bandMarginReleasePending = false;
	scrollExpansion: ScrollExpansionDemand | null = null;
	pageClassHost: HTMLElement | null = null;
	metadataObserver: MutationObserver | null = null;
	pinchScaleNow = 1;
	zoomFloor = MIN_PINCH_SCALE;
	pinchRefScale: number | null = null;
	pinchPending: { next: number } | null = null;
	pinchScrollAt = 0;
	pinchPreview = false;
	pinchPaintedValid = false;
	pinchPaintedX = 0;
	pinchPaintedY = 0;
	pinchPaintedOffsetX = 0;
	pinchPaintedOffsetY = 0;
	pinchGiveEnding = false;
	pinchHeld(): boolean {
		return this.pinchRefScale !== null || this.pinchPreview;
	}
	measureHold: MeasureHold | null = null;
	inUpdate = false;
	resizeOutOfUpdateRaf = 0;
	pinchRatioBase = 1;
	pinchGive: { from: number; to: number; startedAt: number; raf: number; centroid: { x: number; y: number }; stepping: boolean; scrollLeft: number; scrollTop: number; paused: boolean } | null = null;
	pinchLastRatio = 1;
	hoverWatchdog: ReturnType<Window["setTimeout"]> | null = null;
	hoverSeenAt = Number.NEGATIVE_INFINITY;
	frameTicking = false;
	frameRaf = 0;
	frameTickToken: object | null = null;
	predReal: PenSample[] = [];
	predLastTail: readonly PenSample[] = [];
	pinchPaintedTarget: { x: number; y: number; scale: number; columnLocal: number | null; geometry: PinchConstraintGeometry | null } | null = null;
	pinchAnchor: {
		scrollLeft: number;
		scrollTop: number;
		offsetX: number;
		offsetY: number;
		focalX: number;
		focalY: number;
		targetX?: number;
		targetY?: number;
		constraint?: PinchConstraint;
		hostLeft: number;
		hostTop: number;
		columnLocal: number | null;
		contentTopLocal: number | null;
		fromScale: number;
		pageInset?: number | null;
	} | null = null;
	viewportPan = { x: 0, y: 0 };
	pinchStartPan = { x: 0, y: 0 };
	pinchBand = { history: [] as number[], lastPan: { x: 0, y: 0 } };
	bounceOffset = { x: 0, y: 0 };
	previewSettleOwed = false;
	previewPaintedBlank: { x: number; y: number } | null = null;
	bounceState: { hold: object; fromX: number; fromY: number; startedAt: number; raf: number } | null = null;
	bouncedHold: object | null = null;
	boundReadout = { floorX: 0, floorY: 0, bx: 0, width: 0, rawX: 0, cx: 0, rawY: 0, cy: 0,
		dragFrame: false, neverZoomed: false, steady: false, next: 0, fromScale: 0, fromScaleValid: false,
		restCeilX: 0, startX: 0, startY: 0, lastX: 0, lastY: 0, bounded: false, settling: false };
	rasterPan = { x: 0, y: 0 };
	cameraOriginY: CameraOriginY | null = null;
	anchorCameraYLayout = Number.NaN;

	anchorAdoptionEvent = false;

	anchorGateDue = true;
	readonly rasterInputPan = { x: 0, y: 0 };
	committedBlank = false;
	highlightBlank = false;
	readonly pinchHiddenCanvases = new Map<HTMLCanvasElement,string>();
	pinchComposite = false;
	previewPanEngaged = false;
	previewHostOrigin = { left: 0, top: 0, valid: false };
	paperOriginLayout: number | null = null;
	paperOriginLeft: number | null = null;
	paperFontPx = Number.NaN;
	paperRowPx = Number.NaN;
	paperRestZoom = Number.NaN;
	paperWritten = new Map<string, string>();
	paperPitchRefused: string | null = null;
	paperPitchCheckOwed = false;
	previewColumnLocal: number | null = null;
	panSizerEl: HTMLElement | null = null;
	panGuttersEl: HTMLElement | null = null;
	panGuttersMode: GutterPanMode | null = null;
	panGuttersWritten = "";
	textLeans = false;
	panAnchorHold: {
		focalX: number; focalY: number; targetX?: number; targetY?: number; hostLeft: number; hostTop: number;
		columnLocal: number | null; contentTopLocal: number | null; fromScale: number; scrollLeft: number; scrollTop: number; toScale: number; generation: number; path: string | null; container: HTMLElement | null;
		expansion?: { left: number; top: number } | null;
		left: number; top: number; ready: boolean; outcome: "pending" | "converged" | "cancelled" | "failed"; attempts: number; request: unknown; issuance: readonly unknown[];
	} | null = null;
	pinchRaf = 0;
	pinchRasterScale = 1;
	previewInkOffset = 0;
	previewInkOffsetY = 0;
	aboveContentObserver: ResizeObserver | null = null;
	aboveContentHeights = new WeakMap<Element, number>();
	aboveContentShifts = 0;
	rasterColumnLocal: number | null = null;
	rasterColumnScroll = 0;
	previewAnchorStale = false;
	repaintDeferredByPinch = false;
	pinchDeferTimer = 0;
	inkLayer: HTMLElement | null = null;
	band: Band | null = null;
	bandEase: { bounce: object; x: number; y: number } | null = null;
	bandSyncDeferred = false;
	resizeDeferred = false;
	contentStyle: CSSStyleDeclaration | null = null;
	refFontPx = 0;
	lastFontStr = "";
	lastLineHeightStr = "";
	lastSyncFontStr = "";
	cssScale = 1;
	scaleGeometryValid = true;
 viewportGeneration = 0;
 viewportPaneObserver: ResizeObserver | null = null;
 viewportStyleObserver: MutationObserver | null = null;
 viewportStyleFrame = 0;
 viewportStyleStamp = "";
 commitDepth = 0;
 viewportStyleDirty: {path:string|null;container:HTMLElement|null} | null = null;
 viewportLayout: {parent:HTMLElement; paneWidth:number; paneHeight:number; externalScale:number; gutterScreen:number; baseTransform:string; baseZoom:number; zoomVerified?:boolean; width:number; height:number; column:number; columnBox:number; lineContent:number; sizerWidth?:number; sizerMargin?:number; gutterX:number; sizerColumn:boolean; columnInset:boolean; ownLines:boolean; left:string; right:string; columnLocal:number|null; columnReserve:number; columnPad?:number; columnInner?:number; columnAuto:{lineWidth:number;fixed:number;scrollbar:number}|null; styles:Map<string,{value:string;priority:string}>} | null = null;
 hostZoomSupport: boolean | null = null;
 liveForm = false;
 readonly liveFormOff = Platform.isIosApp;
 hostZoomWritten: boolean | null = null;
 scrollbarUnscale: number | null = null;
 viewportHeldBox = false;
 gutterTravel = false;
 blockShiftStart: number | null = null;
 blockLeftEdge = Infinity;
 blockLeftDirty = true;
 private translateSupport: boolean | null = null;
 translateSupported():boolean {
  if(typeof this.translateSupport!=="boolean") {
   const css=(this.winRef as unknown as {CSS?:{supports?:(property:string,value:string)=>boolean}}|undefined)?.CSS;
   this.translateSupport=css?.supports?.("translate","1px 1px")===true;
  }
  return this.translateSupport;
 }
 backingBoxMismatch: {backingW:number; rectBackingW:number} | null = null;

	fontZoom = 1;
	axisChecked = false;
	scrollPositionPatched = false;
	lastReach: {
		required: number;
		scrollWidth: number;
		clientWidth: number;
		overflowX: string;
		patched: boolean;
	} | null = null;

	lastSyncRectLeft = 0;
	lastSyncRectTop = 0;
	lastSyncContentLeft = 0;
	lastSyncDocumentTop = 0;
	lastSyncScrollLeft = 0;
	lastSyncScrollTop = 0;
	lastGoodColumnLeft: number | null = null;
	scrollsDuringStroke = 0;

	lastCommitNote: { x: number; y: number; w: number; h: number } | null = null;
	lastCommitPath: string | null = null;
	lastCommitId = "";
	lastCommitColor = "";
	lastCommitAt = Number.NEGATIVE_INFINITY;

	lastPath: string | null = null;
	lastFile: unknown = null;
	currentFile(): unknown {
		return this.view?.state?.field(editorInfoField, false)?.file ?? null;
	}
	reloadBindingEpoch = 0;
	reloadCameraSettlement: number | null = null;
	undoIdentity: object | null = null;
	undoIdentityStale = false;
	private emptyNoticeGate: EmptyPageNoticeGate | null = null;
	get emptyNotice(): EmptyPageNoticeGate {
		return (this.emptyNoticeGate ??= new EmptyPageNoticeGate());
	}
	scale = 1;
	mediaQuery: MediaQueryList | null = null;
	mediaFn: (() => void) | null = null;
	readonly frame = new StrokeFrame();

	constructor(view: EditorView) {
		this.view = view;
		linesTold(view);
		instances.add(this);
		const noPenYet = (atPenDown: boolean) => !penHardwareEverSeen() && !(atPenDown && !this.penToolsWanted());
		this.releasePenHold = holdKeyboardForEveryPen(view,(atPenDown) => (this.destroyed ? "overlay gone" : Platform.isMobileApp && (this.container === null || noPenYet(atPenDown)) ? "mobile app" : !enabled ? "inline ink off" : penInkEnabled() ? null : "pen ink off"), Platform.isMobileApp, () => this.penToolsWanted());
		if (enabled) this.mount();
	}

	get winRef(): Window {
		return this.view.dom.ownerDocument.defaultView ?? window;
	}

	wheelZoom(e: WheelEvent): void {
		if (!this.noteZoomOn()) return;
		if (!e.ctrlKey && !e.metaKey) return;
		if (this.retiring) return;
		if (this.router?.isStroking) return;
		if (!this.wheelZoomRun.isLive && this.getNoteViewportState().busy) return;
		e.preventDefault();
		e.stopPropagation();
		for (const step of this.wheelZoomRun.feed({
			deltaY: e.deltaY,
			deltaMode: e.deltaMode,
			x: e.clientX,
			y: e.clientY,
			t: performance.now(),
		})) {
			this.pinch(step.phase, step.ratio, step.centroid);
		}
		this.armWheelZoomQuiet();
	}

	private armWheelZoomQuiet(): void {
		if (this.wheelZoomTimer !== 0) return;
		this.wheelZoomTimer = this.winRef.setTimeout(() => {
			this.wheelZoomTimer = 0;
			const end = this.wheelZoomRun.endIfQuiet(performance.now());
			if (end) {
				const before = this.camera.snapshot;
				this.pinch(end.phase, end.ratio, end.centroid);
				selectionTouchAfterSettle(this, before);
				return;
			}
			if (this.wheelZoomRun.isLive) this.armWheelZoomQuiet();
		}, WHEEL_ZOOM_QUIET_MS);
	}

	beforePenDown(): void {
		keepCameraBeforePenDown(this);
		this.endWheelZoomRun();
		const lift = this.panAnchorHold;
		if (lift?.outcome === "pending" && lift.attempts === 0 && lift.toScale !== lift.fromScale) (this.view as unknown as { measure(): void }).measure();
		if (this.pinchGive) this.pausePinchGive();
		slideWillWait(this);
		this.cancelOverscrollBounce();
		rowStays(this);
		this.retirePanSettle("viewport input");
		this.restorePinchLayers();
		if (this.rasterPanNeedsBake()) this.repaint();
	}

	cancelWheelZoomRun(): void {
		if (this.wheelZoomRun?.isLive) this.wheelZoomRun.cancel();
		if (this.wheelZoomTimer) {
			this.winRef.clearTimeout(this.wheelZoomTimer);
			this.wheelZoomTimer = 0;
		}
	}

	endWheelZoomRun(): void {
		if (!this.wheelZoomRun.isLive) return;
		const centroid = this.wheelZoomRun.centroid;
		this.cancelWheelZoomRun();
		this.pinch("end", 1, centroid);
	}

	heldFontRef: string | null = null;
	closing = false;

	owedNoteMove = 0;

	headFrontmatterKeys = (): readonly string[] | null =>
		frontmatterPropertyKeys(this.view.state.sliceDoc(0, 4000));

	lineAnchorPassTimer = 0;
	lineAnchorPassWaits = false;
	lineDrawnAt = 0;

	destroyed = false;
	releasePenHold: () => void = () => {};

	noteCameraRestore: string | null = null;
	readonly noteCameraMeasure = {};

	containerEl(): Element | null {
		return this.container;
	}

	endLiveStroke(preserveMouse = false): void {
		this.router?.finishActiveStroke({ preserveMouse });
	}

	allocateHighlightPair(): void {
		if (!this.highlightPairDeferred) return;
		this.highlightPairDeferred = false;
		const w = this.committedCanvas.width, h = this.committedCanvas.height;
		const backing = this.committedBacking;
		if (!(w > 0 && h > 0) || backing === null) return;
		for (const c of [this.highlightCanvas, this.highlightWetCanvas]) {
			bumpCanvasReallocs();
			c.width = w;
			c.height = h;
		}
		this.highlightCtx.setTransform(backing, 0, 0, backing, 0, 0);
		this.highlightWet.applyDpr(backing);
		this.highlightWet.noteBackingCleared?.();
		this.highlightBlank = true;
	}

	releaseWetIfIdle(): void {
		if (this.wetDeferred || this.wetReleaseOff || this.builder !== null || this.pinchRefScale !== null || this.pinchPreview ||
			!this.wet?.provenBlank || !(this.wetCanvas?.width > 0)) return;
		this.wetDeferred = true;
		this.wetCanvas.width = 0;
		this.wetCanvas.height = 0;
		this.wet.noteBackingCleared();
	}

	allocateWet(): void {
		if (!this.wetDeferred) return;
		this.wetDeferred = false;
		const w = this.committedCanvas.width, h = this.committedCanvas.height;
		const backing = this.committedBacking;
		if (!(w > 0 && h > 0) || backing === null) return;
		bumpCanvasReallocs();
		this.wetCanvas.width = w;
		this.wetCanvas.height = h;
		this.wet.applyDpr(backing);
		this.wet.noteBackingCleared();
	}

	chromeHost(): HTMLElement {
		const parent = this.view.dom.parentElement;
		if (!parent) return this.view.dom;
		if (this.winRef.getComputedStyle(parent).position === "static") {
			parent.setCssStyles({ position: "relative" });
			this.chromeHostPatched = parent;
		}
		return parent;
	}

	backingNow(layoutW?: number, layoutH?: number): number {
		const w = layoutW ?? this.container?.offsetWidth ?? 0;
		const h = layoutH ?? this.container?.offsetHeight ?? 0;
		return backingScale(this.dpr, rasterScale(this.cssScale, this.pinchScaleNow, SCALE_EPSILON), w, h, Platform.isMobileApp);
	}

	paperRewrapY = 0;
	paperColumnDrift = 0;
	paperPanWritten: { x: string; y: string } | null = null;
	paperSnapResidual = { x: 0, y: 0 };
	previewPaperEl: HTMLElement | null = null;
	previewPaperPitch = 0;
	previewPaperPhaseX = 0;
	previewPaperPhaseY = 0;
	previewPaperBox: { top: number; right: number; bottom: number; left: number } | null = null;
	previewPaperKd = 0;
	previewPaperBoxDirty = false;
	previewPaperInset = "";
	previewPaperTransform = "";
	previewPaperHint = "";
	previewPaperRule = Number.NaN;
	previewPaperRide: { margin: number; lean: number; left: number; top: number } | null = null;
	previewPaperSpan = { width: 0, height: 0 };
	previewPaperSize = "";
	paperScrollLeft = Number.NaN;
	paperScrollTop = Number.NaN;
	previewPaperHandoff = false;
	previewPaperSettling = false;
	previewPaperEnded: PreviewPaperEnd | null = null;
	previewPaperSwaps = 0;

	paperGridBox: HTMLElement | null = null;
	paperKindWatch: MutationObserver[] = [];
	paperKindFrame: number | null = null;
	paperGridBoxSize: string | null = null;
	paperGridBoxPanX = "";
	pageGuideBox: HTMLElement | null = null;
	pageGuideBoxKey: string | null = null;
	pageGuideArea: { x: number; full: number; w: number; top: number; h: number } | null = null;
	pageGuidePanWritten: { transform: string; width: string; height: string; open: boolean } | null = null;
	pageGuidesPreviewing = false;

	settlePaperT0 = Number.NaN;
	settlePaperRaf = 0;

	columnRestMargin: number | null = null;

	restingColumnMargin: number | null = null;

	columnMarginDebt = 0;

	panBoundHits = 0;
	panBoundMaxPx = 0;

	get scrollRangeOwners(): WeakMap<SelectionRange, object> {
		return viewportScrollLifetime(this.view).owners;
	}


 scrollResidual={x:0,y:0,left:0,top:0};
 hostTransformScale:number|null=null;
 canvasOffResetPending=false;

	get ownerDocument(): Document {
		return this.view.dom.ownerDocument;
	}

	get hasSelection(): boolean {
		return !this.selection.isEmpty;
	}
}
installCursors(InkOverlayPlugin.prototype);
installLassoSpace(InkOverlayPlugin.prototype);
installInkOverlayClipboard(InkOverlayPlugin.prototype);
installPaperPinch(InkOverlayPlugin.prototype);
installPanSettle(InkOverlayPlugin.prototype);
installInkOverlayViewportBox(InkOverlayPlugin.prototype);
installInkOverlayColumnMargin(InkOverlayPlugin.prototype);
installDiagnostics(InkOverlayPlugin.prototype);
installMeasureHold(InkOverlayPlugin.prototype);
installLayout(InkOverlayPlugin.prototype);
installLifecycle(InkOverlayPlugin.prototype);
installKeys(InkOverlayPlugin.prototype);
installZoomApi(InkOverlayPlugin.prototype);
installPinch(InkOverlayPlugin.prototype);
installLineAnchors(InkOverlayPlugin.prototype);
installReload(InkOverlayPlugin.prototype);
installGestureEnd(InkOverlayPlugin.prototype);
installInkOps(InkOverlayPlugin.prototype);
installErase(InkOverlayPlugin.prototype);
installOverview(InkOverlayPlugin.prototype);
installExtent(InkOverlayPlugin.prototype);
installBand(InkOverlayPlugin.prototype);
installPenSupport(InkOverlayPlugin.prototype);
installPenPath(InkOverlayPlugin.prototype);
installInkOverlayCamera(InkOverlayPlugin.prototype);
installInkOverlayRepaint(InkOverlayPlugin.prototype);

const inkOverlayPlugin = ViewPlugin.fromClass(InkOverlayPlugin, {
	provide: plugin => EditorView.editorAttributes.of(view => {
		const overlay = view.plugin(plugin);
		if (!overlay?.ownsNoteViewport() || !view.dom.style.getPropertyValue("--handwriting-note-column-width")) return null;
		return { class: "handwriting-note-viewport" + (overlay.gutterTravel ? " handwriting-gutter-travel" : "") + (overlay.noteViewportOwnLines() ? " handwriting-note-viewport-own-lines" : "") + (overlay.viewportHeldBox ? " handwriting-note-viewport-held-box" : "") + (overlay.noteScrollbarUnscaled() ? " handwriting-scrollbar-unscaled" : "") };
	}),
});

export const inlineEditorHandlers: DOMEventHandlers<unknown> = {
	keydown(event, view) {
		return view.plugin(inkOverlayPlugin)?.handleKeyDown(event) ?? false;
	},
	keyup(event, view) {
		return view.plugin(inkOverlayPlugin)?.handleKeyUp(event) ?? false;
	},
	paste(event, view) {
		return view.plugin(inkOverlayPlugin)?.handlePaste(event) ?? false;
	},
	pointerdown(event, view) {
		return view.plugin(inkOverlayPlugin)?.handleEditorPointerDown(event) ?? false;
	},
	mousedown(event, view) {
		return view.plugin(inkOverlayPlugin)?.handleEditorMouseDown(event) ?? false;
	},
};
const inlineSelectionKeyHandlers = Prec.highest(EditorView.domEventHandlers(inlineEditorHandlers));

type ViewportScrollLifetime = {
	owners: WeakMap<SelectionRange, object>;
	pending: object | null;
	extension: Extension;
	installed: (state: EditorState) => boolean;
};
const viewportScrollLifetimes = new WeakMap<EditorView, ViewportScrollLifetime>();

export function viewportScrollLifetime(view: EditorView): ViewportScrollLifetime {
	const existing = viewportScrollLifetimes.get(view);
	if (existing) return existing;
	const lifetime: ViewportScrollLifetime = { owners: new WeakMap(), pending: null, extension: [], installed: () => false };
	const extender: Parameters<typeof EditorState.transactionExtender.of>[0] = tr => {
		if (!lifetime.pending) return null;
		if (lifetime.installed(tr.state)) return null;
		return { effects: StateEffect.appendConfig.of(lifetime.extension) };
	};
	lifetime.installed = state =>
		state.facet(EditorView.scrollHandler).includes(consumeViewportScroll) &&
		state.facet(EditorState.transactionExtender).includes(extender);
	const retirement = ViewPlugin.define(() => ({ destroy: () => { lifetime.pending = null; } }));
	lifetime.extension = [Prec.highest(EditorView.scrollHandler.of(consumeViewportScroll)), EditorState.transactionExtender.of(extender), retirement];
	viewportScrollLifetimes.set(view, lifetime);
	return lifetime;
}

export const consumeViewportScroll = (view: EditorView, range: SelectionRange, request?: object): boolean => {
	const lifetime = viewportScrollLifetimes.get(view);
	if (lifetime) lifetime.pending = null;
	const overlay = view.plugin(inkOverlayPlugin);
	return overlay ? overlay.consumeViewportScroll(range, request) : !!lifetime?.owners.has(range);
};

export function inkOverlayExtension(): Extension {
	return [
		Prec.highest(EditorView.scrollHandler.of(consumeViewportScroll)),
		inlineSelectionKeyHandlers,
		inkOverlayPlugin,
		heightsKnown,
		inkHistorySupport((view) => { const overlay = view.plugin(inkOverlayPlugin); return overlay ? { surface: overlay, strokes: (p: string) => inlineInk.strokes(p), correction: (s: InkStroke) => { const g = overlay.lineAnchors.follow.offsetOf(s.id); return { dx: g ? g.dx : 0, dy: overlay.lineAnchorDy(s) }; } } : null; }),
		attachTargetExtension(),
		pasteInView,
	];
}
