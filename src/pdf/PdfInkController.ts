import { diagnosticsEnabled } from "../diag/DiagSwitch";

import { InkStroke } from "../ink/Stroke";
import { EmptyPageNoticeGate } from "../inline/EmptyPageNotice";
import { markerIsCurrent, markerToken } from "../inline/InkClipboard";
import { Point2 } from "../ink/Smoothing";
import { StrokeBuilder } from "../ink/StrokeBuilder";
import type { SnapPreview, SnapPreviewCanvas } from "../inline/SnapPreview";
import { WetInkRenderer } from "../ink/WetInkRenderer";
import { TailRenderer } from "../ink/TailRenderer";
import { PalmShield } from "../input/PalmShield";
import { PinchBridge } from "./PinchBridge";
import { StrokeMetrics } from "../ink/StrokeMetrics";
import { PdfPageAssumption } from "../ink/InkPdf";
import { DEFAULT_PEN, PenStyle } from "../ink/PenStyle";
import {
	peelInkEscapeFloor,
} from "../inline/InkOverlay";
import { InlinePenRouter } from "../inline/InlinePenRouter";
import { PenSample } from "../input/PointerRouter";
import { InkOp } from "../inline/InkHistory";
import { MobileTools } from "../inline/MobileTools";
import { applyLinkStep, clickLink, liftTag, linkSelected, pdfLinkChromeAt, pressTag, type PdfLinkHost } from "./PdfInkLink";
import { PdfInkHistory } from "./PdfInkHistory";
import { PAN_EDGE_CLEAR, type PanEdgeLatch } from "./PanScroll";
import { recordPdfScrollEvent } from "./PdfPanTrace";
import { PageBox, toPagePoint } from "./PageMap";
import {
	Band,
	PageBandBox,
	ScrollerSize,
} from "./PageBand";
import { findScaleFactor, ProbedViewer } from "./PdfViewerProbe";
import { installPdfCursors } from "./PdfInkCursors";
import { installPdfSelection, landWaitingPastes } from "./PdfInkSelection";
import { installPdfTools } from "./PdfInkTools";
import { installPdfTrace } from "./PdfInkTrace";
import { installPdfBand, OVERLAY_CLASS } from "./PdfInkBand";
import { installPdfInkBind } from "./PdfInkBind";
import { installPdfInkPenPath } from "./PdfInkPenPath";
import { installPdfInkCommit } from "./PdfInkCommit";
import { installPdfTextHighlight } from "./PdfTextHighlight";
import { tl } from "../i18n/tl";

export const removedByHistory = new WeakMap<readonly InkStroke[], ReadonlySet<string>>();

export const INK_OVER_CLASS = "handwriting-pdf-ink-over";
export const OWN_CLASSES = [OVERLAY_CLASS, INK_OVER_CLASS, "handwriting-pdf-cursor", "handwriting-pdf-cursor-viewport"];
export const OWN_TOOLBAR_SELECTOR = ".handwriting-mobile-tools, .handwriting-pen-pill";

export type ReticleOutcome =
	| "wrote"
	| "off"
	| "no-probe"
	| "no-scale"
	| "no-cursor-el"
	| "pan-drag"
	| "hand-on-glass";

interface PdfTraceGestureState {
	batchIndex: number;
	lastEmittedIndex: number;
	lastNote: string;
	lastEv: PointerEvent | null;
	reticleAttempts: number;
	reticleOutcomeCounts: Record<string, number>;
}

export function freshPdfTraceState(): PdfTraceGestureState {
	return {
		batchIndex: 0,
		lastEmittedIndex: 0,
		lastNote: "",
		lastEv: null,
		reticleAttempts: 0,
		reticleOutcomeCounts: {},
	};
}

export function isTypingTarget(target: EventTarget | null): boolean {
	const el = target as { tagName?: unknown; isContentEditable?: unknown } | null;
	if (!el || typeof el.tagName !== "string") return false;
	const tag = el.tagName.toLowerCase();
	return tag === "input" || tag === "textarea" || el.isContentEditable === true;
}

export type PenFrame = { boxes: PageBox[]; scale: number; scroller: HTMLElement };

export type SnipResult =
	| { ok: true; bytes: Uint8Array; pageNumber: number }
	| { ok: false; reason: string };

export const PDF_NIB_REFERENCE_SCALE = 2;

export function pdfPenWidth(baseWidth: number, sizeMult: number): number {
	return (baseWidth * sizeMult) / PDF_NIB_REFERENCE_SCALE;
}

export function pointerScale(boxWidthPx: number, pageWidthPt: number, fallback: number): number {
	return pageWidthPt > 0 && boxWidthPx > 0 ? boxWidthPx / pageWidthPt : fallback;
}

export const PROBE_MAX_AGE_MS = 250;

export const SYNC_MIN_GAP_MS = 120;

export type StrokeSource = (pageNumber: number) => readonly InkStroke[];

export type OpMode = "live" | "live-page" | "commit";

export type OpSink = (op: InkOp, mode?: OpMode, sources?: ReadonlyMap<string, string>) => void;

export interface Attached {
	canvas: HTMLCanvasElement;
	paintedScale: number;
	paintedCount: number;
	paintedBand: PageBandBox | null;
}

export interface WetPair {
	wetCanvas: HTMLCanvasElement;
	wet: WetInkRenderer;
	headCanvas: HTMLCanvasElement;
	tail: TailRenderer;
}

export class PdfInkController {
	overlays = new Map<number, Attached>();
	band: Band | null = null;
	bandBackingPx = 0;
	bandBackingDpr = 0;
	scrollerSize: ScrollerSize | null = null;
	readonly onScroll = (): void => {
		const scroller = this.boundScroller;
		if (!scroller) return;
		this.clearSnapPreview();
		const scrollDiagOn = diagnosticsEnabled();
		const scrollT0 = scrollDiagOn ? performance.now() : 0;
		const pan = this.panLast;
		if (pan !== null) {
			pan.scrollX = scroller.scrollLeft;
			pan.scrollY = scroller.scrollTop;
		}
		const repaint = this.syncBand(scroller);
		if (repaint) this.schedule();
		if (scrollDiagOn) {
			recordPdfScrollEvent(
				{ t: scrollT0, handlerMs: performance.now() - scrollT0, repaint },
				this.win
			);
		}
	};
	pair: WetPair | null = null;
	washedPair: WetPair | null = null;
	wetHostPage = 0;
	pairBand: PageBandBox | null = null;
	wetHighlighter = false;
	panLast: { x: number; y: number; scrollX: number; scrollY: number } | null = null;
	panEdge: PanEdgeLatch = PAN_EDGE_CLEAR;
	spaceLineY: number | null = null;
	spaceIds: string[] = [];
	spaceLastY = 0;
	spaceTotalDy = 0;
	mouseStroke = false;

	snapPreview: SnapPreview | null = null;
	snapCanvas: SnapPreviewCanvas | null = null;
	snapSealed = false;

	lastDownDebug: string | null = null;
	disposers: Array<() => void> = [];
	palmShield = new PalmShield();
	pinchBridge = new PinchBridge(
		() => this.idle,
		() => {
			const page = this.boundScroller?.querySelector("div.page[data-page-number]");
			if (!(page instanceof HTMLElement)) return null;
			return findScaleFactor(page, this.win).value;
		},
		(identifier) => this.palmShield.hasSwallowedContact(identifier)
	);
	metrics = new StrokeMetrics();
	metricsLive = false;
	frameTicking = false;
	presentProbePending = false;
	predReal: PenSample[] = [];
	predLastTail: PenSample[] = [];
	syncQueued = false;
	lastScale = 0;
	probedCache: ProbedViewer | null = null;
	probedAt = 0;
	probedValid = false;
	lastSyncAt = 0;
	trailingSync: ReturnType<Window["setTimeout"]> | null = null;
	probeReads = 0;
	probeServed = 0;
	probeInStroke = 0;
	boundScroller: HTMLElement | null = null;
	panelFrame = 0;
	focusBinding: { scroller: HTMLElement; addedTabindex: boolean; priorFocus: HTMLElement | null } | null = null;
	cursorScroller: HTMLElement | null = null;
	panHoverScroller: HTMLElement | null = null;
	ro: ResizeObserver | null = null;
	pageSize = new Map<number, { wPt: number; hPt: number }>();
	rotated = new Set<number>();
	warnedRotated = new Set<number>();

	warnedNoId = false;
	warnedInkNotReady = false;
	warnedNoViewer = false;

	builder: StrokeBuilder | null = null;
	strokePageNumber = 0;
	strokeStyle: PenStyle = { ...DEFAULT_PEN };
	router: InlinePenRouter | null = null;
	frame: PenFrame | null = null;
	wetFrom: { x: number; y: number; pressure: number } | null = null;
	wetBegun = false;
	wetFlat = false;
	erasing = false;
	lassoPts: Point2[] = [];
	selected: string[] = [];
	selectionPage = 0;
	dragFrom: Point2 | null = null;
	dragTotal = { dx: 0, dy: 0 };
	editFrame: number | null = null;
	editPaint: { box: PageBox; kind: "lasso" | "space" } | null = null;
	editTarget: { path: string; page: number; strokeIds: string[] } | null = null;
	editDelta = { dx: 0, dy: 0 };

	cursorEl: HTMLElement | null = null;
	cursorDisposed = false;
	cursorTimer: ReturnType<Window["setTimeout"]> | null = null;
	lastCursorTransform: string | null = null;
	cursorTraceHidden = true;
	pdfTrace: PdfTraceGestureState = freshPdfTraceState();
	tools: MobileTools | null = null;
	unwatchPenTools: (() => void) | null = null;
	eraseFrom: InkStroke[] | null = null;
	readonly emptyPageNotice = new EmptyPageNoticeGate();
	claimedPages = new Set<number>();
	mounted = false;
	liveDirty = false;
	unknownTool: (id: string) => boolean = () => false;

	constructor(
		readonly root: HTMLElement,
		public win: Window,
		readonly strokes: StrokeSource,
		readonly documentId: () => string | null = () => null,
		readonly allStrokes: () => readonly InkStroke[],
		readonly onOp: OpSink = () => {},
		readonly exec: (commandId: string) => void = () => {},
		readonly notify: (message: string) => void = () => {},
		readonly persist: (id: string) => void = () => {},
		readonly syntheticSources: () => boolean = () => false,
		readonly pageAssumption: () => PdfPageAssumption = () => "auto",
		readonly inkReady: () => boolean = () => true,
		readonly openingCarries: () => boolean = () => false,
		readonly documentFile: () => string | null = () => null,
		readonly linkHost: () => PdfLinkHost | null = () => null
	) {
		const guarded = this.historyStep.bind(this);
		this.historyStep = redo => {
			landWaitingPastes(this);
			return this.history.step(redo, guarded, (entry, forward) => applyLinkStep(this, entry, forward), () => this.refreshStrip());
		};
	}

	readonly onLinkClick = (event: MouseEvent) => clickLink(this, event);
	readonly onTagPress = (event: PointerEvent) => pressTag(this, event);
	readonly onTagLift = (event: PointerEvent) => liftTag(this, event);

	linkSelected() {
		return linkSelected(this);
	}

	pdfLinkChromeAt(page: number, point: { x: number; y: number }) {
		return pdfLinkChromeAt(this, page, point);
	}

	history = new PdfInkHistory();

	handlePaste = (ev: ClipboardEvent): void => {
		const text = ev.clipboardData?.getData("text/plain") ?? "";
		if (text === "" || markerToken(text) === null) return;
		ev.preventDefault();
		ev.stopPropagation();
		if (isTypingTarget(ev.target)) {
			this.notify(tl("Handwriting: ink pastes on the page, not in a text field"));
			return;
		}
		if (!markerIsCurrent(text)) {
			this.notify(tl("Handwriting: that ink was copied before the app restarted"));
			return;
		}
		this.pasteFromClipboard();
	};

	handleKeyDown = (ev: KeyboardEvent): void => {
		if (isTypingTarget(ev.target)) return;
		if (this.peelTextBarEscape(ev)) return;
		if (this.peelEscapeSelection(ev)) return;
		if (peelInkEscapeFloor(ev)) return;
		if (ev.key === "Delete" || ev.key === "Backspace") {
			landWaitingPastes(this);
			if (!this.hasSelection) return;
			this.deleteSelectionCommand();
			ev.preventDefault();
			return;
		}
		if ((ev.ctrlKey || ev.metaKey) && !ev.altKey) {
			const typed = ev.key.toLowerCase();
			const key = /^[a-z]$/.test(typed) ? typed : /^Key[A-Z]$/.test(ev.code ?? "") ? ev.code.slice(3).toLowerCase() : typed;
			if ((key === "c" || key === "x") && !this.textSelectionLive()) {
				landWaitingPastes(this);
				if (this.hasSelection) {
					ev.preventDefault();
					if (key === "c") this.copySelection();
					else this.cutSelectionCommand();
					return;
				}
			}
		}
		if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) return;
		const typed = ev.key.toLowerCase();
		const key = /^[a-z]$/.test(typed) ? typed : /^Key[A-Z]$/.test(ev.code ?? "") ? ev.code.slice(3).toLowerCase() : typed;
		const redo = key === "y" || (key === "z" && ev.shiftKey);
		if (key !== "z" && key !== "y") return;
		if (this.historyStep(redo)) {
			ev.preventDefault();
			ev.stopPropagation();
		}
	};

	get idle(): boolean {
		return (
			this.builder === null &&
			!this.erasing &&
			!this.dragFrom &&
			this.lassoPts.length === 0 &&
			this.spaceLineY === null
		);
	}

	get attachedCount(): number {
		return this.overlays.size;
	}

	get orphanCount(): number {
		let count = 0;
		for (const a of this.overlays.values()) if (!a.canvas.isConnected) count++;
		return count;
	}

	pagePoint(box: PageBox, scale: number, sample: PenSample, scroller: HTMLElement) {
		const content = this.toContent(sample, scroller);
		return toPagePoint(box, scale, content.x, content.y);
	}

	get hasSelection(): boolean {
		return this.selectionBounds(this.selectionPage) !== null;
	}

	drawSpaceLine(box: PageBox): void {
		const pair = this.wetOn(box.pageNumber);
		const cam = this.cameraFor(box);
		if (!pair || !cam || this.spaceLineY === null) return;
		const ctx = pair.wetCanvas.getContext("2d");
		if (!ctx) return;
		ctx.clearRect(0, 0, box.widthPx, box.heightPx);
		ctx.save();
		ctx.strokeStyle = "#4b7bec";
		ctx.lineWidth = 1;
		ctx.setLineDash([6, 4]);
		const y = this.spaceLineY * cam.zoom;
		ctx.beginPath();
		ctx.moveTo(0, y);
		ctx.lineTo(box.widthPx, y);
		ctx.stroke();
		ctx.restore();
	}

	get identified(): boolean {
		return this.documentId() !== null;
	}
}

installPdfCursors(PdfInkController.prototype);
installPdfSelection(PdfInkController.prototype);
installPdfTools(PdfInkController.prototype);
installPdfTrace(PdfInkController.prototype);
installPdfBand(PdfInkController.prototype);
installPdfInkBind(PdfInkController.prototype);
installPdfInkPenPath(PdfInkController.prototype);
installPdfInkCommit(PdfInkController.prototype);
installPdfTextHighlight(PdfInkController.prototype);
