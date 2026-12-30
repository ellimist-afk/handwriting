import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { CameraState } from "../camera/coordinates";
import { InkPoint, InkStroke } from "../ink/Stroke";
import { markPenHardwareSeen, markPenSeen } from "../inline/PenToolsMode";
import { StrokeBuilder } from "../ink/StrokeBuilder";
import { adaptiveCaps, buildTail, correctionError, EINK_CAPS } from "../ink/Prediction";
import { presentLagMs, recordPresentAge } from "../ink/LatencyEstimate";
import { predictionEinkOn, predictionEnabled } from "../inline/StrokePrediction";
import { strokeIdsBelow } from "../inline/InsertSpace";
import { DEFAULT_PEN, HIGHLIGHTER_PEN } from "../ink/PenStyle";
import { getInkColorHex } from "../ink/InkColor";
import { getInkSizeMult, getInlineTool } from "../inline/InkOverlay";
import { shapeSnapOn } from "../inline/InkOverlayToolState";
import { SNAP_PREVIEW_CLASS, SnapPreview, SnapPreviewCanvas } from "../inline/SnapPreview";
import { snapTry } from "../diag/SnapTryRow";
import { withInkPage, withRawInk } from "../ink/InkTheme";
import { MAX_OVERLAY_PX, OVERLAY_CLASS } from "./PdfInkBand";
import { farWallSlide, wallSlide } from "../inline/LassoTransform";
import { PenSample } from "../input/PointerRouter";
import { newStrokeId } from "../ink/Stroke";
import { splitStrokeByCircle, strokesHitByCircle } from "../ink/Eraser";
import { getEraserRadiusPx, getEraserWholeStrokes } from "../inline/InkOverlay";
import { stripPenDown, stripPenFocus } from "../inline/StripPenChrome";
import { penContactIntent, tipMode } from "../inline/TipMode";
import { PAN_EDGE_CLEAR, panBatchDelta, panEdgeContact, panScrollLimit, panScrollNext } from "./PanScroll";
import { coalescedCount, recordPdfPanMove } from "./PdfPanTrace";
import { drawnBox } from "../ink/StrokeOutline";
import { dragRoom, pageAt, PageBox, stepInRoom, toPagePoint } from "./PageMap";
import { bandBacking, scrollerSizeOf } from "./PageBand";
import { installMethods } from "../inline/InstallMethods";
import { freshPdfTraceState, isTypingTarget, pdfPenWidth, pointerScale, type ReticleOutcome, type WetPair, type PdfInkController } from "./PdfInkController";
import { tl } from "../i18n/tl";
import { pdfInkNotReady } from "./PdfInkNotReady";
import { landWaitingPastes } from "./PdfInkSelection";
import { eraseSlots, rememberCut, splitParents, type EraseSlot } from "./PdfInkHistory";

type EraseContact = {
	revision?: number;
	neighbours: Map<string, EraseSlot>;
	originals: Map<string, { stroke: InkStroke; pieces: InkStroke[]; slot: EraseSlot }>;
	pieces: Map<string, string>;
};
const eraseContacts = new WeakMap<readonly InkStroke[], EraseContact>();

declare module "./PdfInkController" {
	interface PdfInkController {
		toContent(sample: PenSample, scroller: HTMLElement): { x: number; y: number };
		penDown(sample: PenSample, ev?: PointerEvent): void;
		penRaw(samples: PenSample[], ev?: PointerEvent): void;
		drawPredictedTail(ev: PointerEvent, box: PageBox, scale: number, scroller: HTMLElement): void;
		scaleFor(box: PageBox, fallback: number): number;
		cameraFor(box: PageBox): CameraState | null;
		drawContact(pair: WetPair, cam: CameraState, point: InkPoint): void;
		drawHead(pair: WetPair, cam: CameraState): void;
		drawWet(box: PageBox, point: InkPoint): void;
		opList(): readonly InkStroke[];
		eraseAt(box: PageBox, scale: number, sample: PenSample, scroller: HTMLElement): void;
		recordErase(id: string): void;
		beginSnapPreview(sample: PenSample, ev: PointerEvent | undefined, box: PageBox): void;
		clearSnapPreview(): void;
	}
}

	function toContent(this: PdfInkController, sample: PenSample, scroller: HTMLElement): { x: number; y: number } {
		return { x: sample.x + scroller.scrollLeft, y: sample.y + scroller.scrollTop };
	}

	function penDown(this: PdfInkController, sample: PenSample, ev?: PointerEvent): void {
		this.pdfTrace = freshPdfTraceState();
		if (ev?.pointerType === "pen") markPenHardwareSeen();
		else markPenSeen();
		if (!this.probe()) {
			if (!this.warnedNoViewer) {
				this.warnedNoViewer = true;
				this.notify(
					tl("Handwriting: this PDF pane is not ready for ink - click the page once, or reopen the file.")
				);
			}
			return;
		}
		this.warnedNoViewer = false;
		this.ensureTools();
		if (!this.documentId()) {
			if (!this.warnedNoId) {
				this.warnedNoId = true;
				this.notify(tl("Handwriting: still identifying this PDF, ink starts in a moment"));
			}
			return;
		}
		this.warnedNoId = false;
		const probed = this.probe();
		if (!probed || probed.scaleFactor === null) return;
		const scroller = probed.scroller;
		const boxes: PageBox[] = probed.pages.map((p) => ({
			pageNumber: p.pageNumber,
			leftPx: p.leftPx,
			topPx: p.topPx,
			widthPx: p.widthPx,
			heightPx: p.heightPx,
		}));
		const content = this.toContent(sample, scroller);
		const box = pageAt(boxes, content.x, content.y);
		if (!box) return;
		const intent = penContactIntent(ev?.buttons ?? 0, ev?.button ?? -1, tipMode());
		const turn = this.viewTurn();
		if (this.rotated.has(box.pageNumber) || (turn !== null && turn !== 0 && intent !== "pan")) {
			if (!this.warnedRotated.has(box.pageNumber)) {
				this.warnedRotated.add(box.pageNumber);
				this.notify(tl("Handwriting: ink on a rotated PDF page is not supported"));
			}
			return;
		}
		if (intent !== "ink" && intent !== "pan" && (!this.inkReady() || this.openingCarries())) {
			if (!this.warnedInkNotReady) {
				this.warnedInkNotReady = true;
				this.notify(pdfInkNotReady());
			}
			return;
		}
		this.warnedInkNotReady = false;
		landWaitingPastes(this, false);
		stripPenDown(this.tools);
		this.pinchBridge.cancel();
		const priorFocus = scroller.ownerDocument?.activeElement;
		const typing = isTypingTarget(priorFocus ?? null);
		if (!(typing && this.root.contains?.(priorFocus ?? null) && priorFocus?.closest?.(".pdf-findbar"))) {
			if (typing && scroller.contains?.(priorFocus ?? null)) (priorFocus as HTMLElement).blur?.();
			stripPenFocus(scroller);
			if (this.focusBinding?.scroller === scroller && priorFocus !== scroller && scroller.ownerDocument?.activeElement === scroller) {
				this.focusBinding.priorFocus = priorFocus as HTMLElement | null;
			}
			const now = typing ? this.toContent(sample, scroller) : content;
			if (now.x !== content.x || now.y !== content.y) {
				this.onScroll();
				return intent === "erase" || intent === "space" ? undefined : this.penDown(sample, ev);
			}
		}
		const scale = this.scaleFor(box, probed.scaleFactor);
		this.frame = { boxes, scale, scroller };
		this.recordDown(ev, sample, box, scale, scroller, content);
		this.strokePageNumber = box.pageNumber;
		const strokePageEl = this.pageElement(scroller, box.pageNumber);
		if (strokePageEl) this.attachPair(strokePageEl, box);
		this.mouseStroke = ev?.pointerType === "mouse";
		if (!this.mouseStroke) this.concealCursor();
		this.erasing = intent === "erase";
		if (diagnosticsEnabled()) this.tracePenDown(ev, box, scale, intent, probed);
		if (intent === "lasso") {
			this.lassoDown(box, scale, sample, probed.scroller);
			return;
		}
		if (!this.erasing && this.selected.length > 0 && (turn === null || turn === 0)) {
			const p = toPagePoint(box, scale, content.x, content.y);
			if (p && this.selectionGrabbed(box.pageNumber, p, scale)) {
				this.lassoDown(box, scale, sample, probed.scroller);
				return;
			}
		}
		if (intent === "pan") {
			this.pinchBridge.forgetSettle();
			this.clearSelection();
			this.panLast = {
				x: sample.x,
				y: sample.y,
				scrollX: scroller.scrollLeft,
				scrollY: scroller.scrollTop,
			};
			this.panEdge = PAN_EDGE_CLEAR;
			this.beginPanDragCursor(scroller);
			return;
		}
		if (intent === "space") {
			this.clearSelection();
			const p = toPagePoint(box, scale, content.x, content.y);
			if (!p) return;
			const here = this.strokes(box.pageNumber);
			this.spaceIds = strokeIdsBelow(here, p.y);
			if (this.spaceIds.length === 0) {
				this.notify(tl("Handwriting: no ink below the line"));
				return;
			}
			this.spaceLineY = p.y;
			this.spaceLastY = p.y;
			this.spaceTotalDy = 0;
			this.drawSpaceLine(box);
			this.showSpaceCursor(sample);
			return;
		}
		this.clearSelection();
		if (this.erasing) {
			this.eraseFrom = [...this.opList()];
			eraseContacts.set(this.eraseFrom, { originals: new Map(), pieces: new Map(), neighbours: new Map() });
			this.sayIfPageEmpty(box.pageNumber, "erase");
			this.metrics.begin("pdf-erase", performance.now());
			this.metricsLive = true;
			this.startFrameTicker();
			this.showEraserCursor(sample);
			this.eraseAt(box, scale, sample, probed.scroller);
			return;
		}
		const tool = getInlineTool();
		this.strokeStyle = {
			...(tool === "highlighter" ? HIGHLIGHTER_PEN : DEFAULT_PEN),
			color: getInkColorHex(tool),
			baseWidth: pdfPenWidth(
				tool === "highlighter" ? HIGHLIGHTER_PEN.baseWidth : DEFAULT_PEN.baseWidth,
				getInkSizeMult(tool)
			),
		};
		this.builder = new StrokeBuilder(
			tool,
			this.strokeStyle.color,
			this.strokeStyle.baseWidth,
			undefined,
			this.mouseStroke ? "mouse" : undefined
		);
		this.builder.start(sample.timestamp);
		this.predReal = [];
		this.predLastTail = [];
		this.metrics.begin("pdf-ink", performance.now());
		this.metricsLive = true;
		this.startFrameTicker();
		this.wetFrom = null;
		this.wetBegun = false;
		this.wetFlat = tool === "highlighter";
		this.ensureOverlay(box.pageNumber);
		const pair = this.wetOn(box.pageNumber);
		if (pair) {
			pair.wet.clear(box.widthPx, box.heightPx);
			pair.wet.shape = !this.mouseStroke;
		}
		this.wetHighlighter = tool === "highlighter";
		this.dressWet(this.overlays.get(box.pageNumber));
		this.penRaw([sample], ev);
		this.beginSnapPreview(sample, ev, box);
	}

	function beginSnapPreview(this: PdfInkController, sample: PenSample, ev: PointerEvent | undefined, box: PageBox): void {
		this.clearSnapPreview();
		this.snapSealed = false;
		const builder = this.builder;
		const frame = this.frame;
		if (!shapeSnapOn || ev?.pointerType !== "pen" || !builder || !frame) return;
		if (!Number.isFinite(frame.scale) || frame.scale <= 0) return;
		const id = this.documentId();
		const page = box.pageNumber;
		const tool = getInlineTool();
		const color = getInkColorHex(tool);
		const size = getInkSizeMult(tool);
		const scroller = frame.scroller;
		const win = this.win;
		this.snapCanvas ??= new SnapPreviewCanvas(`${SNAP_PREVIEW_CLASS} ${OVERLAY_CLASS}`);
		let look: { backing: number; dark: boolean | null } | null = null;
		const walls = { right: box.widthPx / frame.scale, bottom: box.heightPx / frame.scale };
		this.snapPreview = new SnapPreview({
			clock: win,
			valid: () => shapeSnapOn && this.documentId() === id && getInlineTool() === tool &&
				getInkColorHex(tool) === color && getInkSizeMult(tool) === size && this.snapCanvas?.element?.isConnected !== false,
			snapshot: () => builder.snapshot(),
			show: (stroke) => {
				const pageEl = this.pageElement(scroller, page);
				const cam = this.cameraFor(box);
				if (!pageEl || !cam) return false;
				look ??= {
					backing: bandBacking(box.widthPx, box.heightPx, this.backingFor(pageEl, box)?.backing ?? (win.devicePixelRatio || 1), MAX_OVERLAY_PX),
					dark: tool === "highlighter" ? null : this.wetOn(page)?.wet.pageDark?.() ?? null,
				};
				const { backing, dark } = look;
				const draw = (): boolean => this.snapCanvas!.show(pageEl, cam, stroke, box.widthPx, box.heightPx, backing);
				const drawn = dark === null ? withRawInk(draw) : withInkPage(dark, draw);
				if (drawn) this.snapCanvas!.element?.setCssProps({ right: "auto", bottom: "auto" });
				return drawn;
			},
			hide: () => this.snapCanvas?.clear(),
			world: (x, y) => toPagePoint(box, frame.scale, x + scroller.scrollLeft, y + scroller.scrollTop)!,
			ended: () => {
				if (this.builder === builder) this.snapSealed = true;
			},
			frame: { request: (draw) => win.requestAnimationFrame(() => draw()), cancel: (handle) => win.cancelAnimationFrame(handle) },
			walls,
		}, (stroke, dwell) => insidePage(snapTry(stroke, dwell, "pdf pen"), walls));
		this.snapPreview.start(sample.x, sample.y);
	}

	const PAGE_ORIGIN = { x: 0, y: 0, width: 0, height: 0 };

	function insidePage(fit: InkStroke | null, walls: { right: number; bottom: number }): InkStroke | null {
		if (!fit) return null;
		const far = farWallSlide(PAGE_ORIGIN, fit.bbox, walls.right, walls.bottom);
		const inside = far.x === 0 && far.y === 0 ? fit : slid(fit, far.x, far.y);
		const near = wallSlide(PAGE_ORIGIN, inside.bbox);
		return near.x === 0 && near.y === 0 ? inside : slid(inside, near.x, near.y);
	}

	function slid(stroke: InkStroke, dx: number, dy: number): InkStroke {
		const points = stroke.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }));
		return { ...stroke, points, bbox: { ...stroke.bbox, x: stroke.bbox.x + dx, y: stroke.bbox.y + dy } };
	}

	function clearSnapPreview(this: PdfInkController): void {
		this.snapPreview?.clear();
		this.snapPreview = null;
		this.snapCanvas?.clear();
	}

	function penRaw(this: PdfInkController, samples: PenSample[], ev?: PointerEvent): void {
		const frame = this.frame;
		const builder = this.builder;
		const diagOn = diagnosticsEnabled();
		if (diagOn) this.pdfTrace.batchIndex++;
		if (!frame) {
			if (diagOn) this.traceRawBatch("dropped-no-frame", samples.length, ev, "reticle=n/a");
			return;
		}
		const scroller = frame.scroller;
		this.probeInStroke++;
		if (this.panLast !== null) {
			const from = this.panLast;
			const panT0 = diagOn ? performance.now() : 0;
			const batch = panBatchDelta(from, samples);
			const start = { x: from.scrollX, y: from.scrollY };
			let limit = panScrollLimit(this.scrollerSize);
			let to = panScrollNext(start, batch, limit);
			let edge = panEdgeContact(to, limit, this.panEdge);
			if (edge.remeasure) {
				this.scrollerSize = scrollerSizeOf(scroller);
				limit = panScrollLimit(this.scrollerSize);
				to = panScrollNext(start, batch, limit);
				edge = panEdgeContact(to, limit, edge.latch);
			}
			this.panEdge = edge.latch;
			scroller.scrollLeft = to.x;
			scroller.scrollTop = to.y;
			this.panLast = { x: batch.last.x, y: batch.last.y, scrollX: to.x, scrollY: to.y };
			if (diagOn) {
				recordPdfPanMove(
					{
						t: panT0,
						handlerMs: performance.now() - panT0,
						dx: to.x - from.scrollX,
						dy: to.y - from.scrollY,
						samples: samples.length,
						coalesced: coalescedCount(ev),
						ptr: ev?.pointerType ?? "",
					},
					this.win
				);
				this.traceRawBatch("pan", samples.length, ev, "reticle=n/a");
			}
			return;
		}
		const box = frame.boxes.find((b) => b.pageNumber === this.strokePageNumber);
		if (!box) {
			if (diagOn) this.traceRawBatch("dropped-no-box", samples.length, ev, "reticle=n/a");
			return;
		}
		if (this.spaceLineY !== null) {
			const id = this.documentId();
			for (const s of samples) {
				const content = this.toContent(s, scroller);
				const p = toPagePoint(box, frame.scale, content.x, content.y);
				if (!p) continue;
				const room = dragRoom(this.spaceIds, box, frame.scale, () => {
					const moving = new Set(this.spaceIds);
					return this.strokes(box.pageNumber).filter((st) => moving.has(st.id)).map(drawnBox);
				});
				const penDy = p.y - this.spaceLastY;
				const dy = stepInRoom(this.spaceTotalDy, penDy, room.minY, room.maxY);
				if (dy === 0) continue;
				this.spaceLastY = dy === penDy ? p.y : this.spaceLastY + dy;
				this.spaceTotalDy += dy;
				this.spaceLineY += dy;
				if (id) this.queueEditFrame(box, "space", id, this.strokePageNumber, this.spaceIds, 0, dy);
			}
			const lastSpace = samples[samples.length - 1];
			if (lastSpace) this.showSpaceCursor(lastSpace);
			if (diagOn) this.traceRawBatch("space", samples.length, ev, "reticle=n/a");
			return;
		}
		if (this.lassoPts.length > 0 || this.dragFrom) {
			for (const s of samples) this.lassoMove(box, frame.scale, s, scroller);
			const lastLasso = samples[samples.length - 1];
			if (lastLasso) this.showLassoCursor(lastLasso);
			if (diagOn) this.traceRawBatch("lasso", samples.length, ev, "reticle=n/a");
			return;
		}
		if (!builder && !this.erasing) {
			if (diagOn) this.traceRawBatch("dropped-no-builder", samples.length, ev, "reticle=n/a");
			return;
		}
		if (this.erasing) {
			for (const s of samples) this.eraseAt(box, frame.scale, s, scroller);
			const last = samples[samples.length - 1];
			const outcome = last ? this.showEraserCursor(last) : null;
			if (diagOn) {
				this.recordReticleOutcome(outcome);
				this.traceRawBatch("erase", samples.length, ev, this.describeReticleOutcome(outcome));
			}
			return;
		}
		if (!builder) return;
		const t0 = performance.now();
		if (ev) this.metrics.recordEvent("raw", samples.length, t0 - ev.timeStamp, true);
		const newest = samples[samples.length - 1];
		const held = newest !== undefined && this.snapPreview?.holding === true && this.snapPreview.move(newest.x, newest.y);
		if (newest && (held || this.snapSealed)) {
			if (this.cursorEl) this.showCursor(newest);
			this.wetOn(box.pageNumber)?.tail.clear();
			if (diagOn) this.traceRawBatch(held ? "snap" : "snap-sealed", samples.length, ev, "reticle=n/a");
			return;
		}
		let accepted = 0;
		let lastDrawOutcome: ReticleOutcome | null = null;
		for (const s of samples) {
			this.snapPreview?.move(s.x, s.y);
			const content = this.toContent(s, scroller);
			const p = toPagePoint(box, frame.scale, content.x, content.y);
			if (!p) continue;
			const point = builder.add(p.x, p.y, s.pressure, s.timestamp, s.tiltX, s.tiltY);
			this.wetFrom = { x: p.x, y: p.y, pressure: s.pressure };
			this.predReal.push({ ...s, x: p.x, y: p.y });
			if (this.predReal.length > 12) this.predReal.shift();
			if (point) {
				this.drawWet(box, point);
				accepted++;
			}
			if (this.mouseStroke) lastDrawOutcome = this.showCursor(s, "mouse");
		}
		if (accepted === 0 && builder.lastPoint) {
			const pair = this.wetOn(box.pageNumber);
			const cam = this.cameraFor(box);
			if (pair && cam) {
				if (builder.pointCount === 1) this.drawContact(pair, cam, builder.lastPoint);
				else this.drawHead(pair, cam);
			}
		}
		if (ev && predictionEnabled()) this.drawPredictedTail(ev, box, frame.scale, scroller);
		const drawEnd = performance.now();
		const newestTs = samples[samples.length - 1]?.timestamp ?? t0;
		this.metrics.recordAccepted(accepted);
		this.metrics.recordDraw(drawEnd - t0, drawEnd - newestTs);
		if (!this.presentProbePending) {
			this.presentProbePending = true;
			this.win.requestAnimationFrame(() => {
				this.presentProbePending = false;
				const presentAge = performance.now() - newestTs;
				recordPresentAge(presentAge);
				this.metrics.recordPresent(presentAge);
			});
		}
		if (diagOn) {
			if (this.mouseStroke) this.recordReticleOutcome(lastDrawOutcome);
			this.traceRawBatch("draw", samples.length, ev, this.describeReticleOutcome(lastDrawOutcome));
		}
	}

	function drawPredictedTail(this: PdfInkController, ev: PointerEvent, box: PageBox, scale: number, scroller: HTMLElement): void {
		const pair = this.wetOn(box.pageNumber);
		const cam = this.cameraFor(box);
		const newest = this.predReal[this.predReal.length - 1];
		if (!pair || !cam || !newest) return;
		const toScreen = (s: PenSample): PenSample => ({ ...s, x: s.x * scale, y: s.y * scale });
		if (this.predLastTail.length > 0) {
			const err = correctionError(this.predLastTail.map(toScreen), toScreen(newest));
			if (err !== undefined) this.metrics.recordCorrection(err);
		}
		const predicted = (this.router?.predictedSamples(ev) ?? []).map((pr) => ({
			...pr,
			x: pr.x + scroller.scrollLeft - box.leftPx,
			y: pr.y + scroller.scrollTop - box.topPx,
		}));
		const caps = predictionEinkOn() ? EINK_CAPS : adaptiveCaps(presentLagMs());
		const result = buildTail(
			this.predReal.map(toScreen),
			predicted,
			predicted.length > 0 ? "chromium" : "extrap",
			caps
		);
		this.metrics.setPrediction("on", result.source, caps.maxHorizonMs);
		this.predLastTail = result.points.map((s) => ({ ...s, x: s.x / scale, y: s.y / scale }));
		if (result.suppressed || result.points.length === 0) {
			this.metrics.recordTailSuppressed();
			return;
		}
		this.metrics.recordTail(result.points.length, result.horizonMs, result.tipDistPx);
		pair.tail.draw(
			newest.x * scale,
			newest.y * scale,
			result.points,
			this.strokeStyle.color,
			pair.wet.liveWidthPx(cam, this.strokeStyle, newest.pressure)
		);
	}

	function scaleFor(this: PdfInkController, box: PageBox, fallback: number): number {
		return pointerScale(box.widthPx, this.pageSize.get(box.pageNumber)?.wPt ?? 0, fallback);
	}

	function cameraFor(this: PdfInkController, box: PageBox): CameraState | null {
		const wPt = this.pageSize.get(box.pageNumber)?.wPt ?? 0;
		if (wPt <= 0) return null;
		return { x: 0, y: 0, zoom: box.widthPx / wPt };
	}

	function drawContact(this: PdfInkController, pair: WetPair, cam: CameraState, point: InkPoint): void {
		pair.tail.clear();
		pair.tail.drawHead(
			cam,
			this.strokeStyle,
			{ x: point.x, y: point.y },
			{ x: point.x, y: point.y },
			point.pressure,
			pair.wet.contactHalfWidth(this.strokeStyle, point.pressure)
		);
	}

	function drawHead(this: PdfInkController, pair: WetPair, cam: CameraState): void {
		const head = pair.wet.head();
		pair.tail.clear();
		if (head) {
			pair.tail.drawHead(
				cam,
				this.strokeStyle,
				head.from,
				head.to,
				head.pressure,
				pair.wet.liveHalfWidth(this.strokeStyle, head.pressure)
			);
			const end = this.washedPair === pair ? pair.wet.stripEnd() : undefined;
			if (end) pair.tail.cutDisc(cam, end, head);
		}
	}

	function drawWet(this: PdfInkController, box: PageBox, point: InkPoint): void {
		const pair = this.wetOn(box.pageNumber);
		const cam = this.cameraFor(box);
		if (!pair || !cam) return;
		if (this.wetBegun) {
			pair.wet.appendPoint(cam, this.strokeStyle, point);
		} else {
			this.wetBegun = true;
			pair.wet.beginStroke(point, this.strokeStyle, this.wetFlat, this.builder!.resolvedPressureProfile);
			this.drawContact(pair, cam, point);
			return;
		}
		this.drawHead(pair, cam);
	}

	function opList(this: PdfInkController): readonly InkStroke[] {
		return this.allStrokes();
	}

	function eraseAt(this: PdfInkController, box: PageBox, scale: number, sample: PenSample, scroller: HTMLElement): void {
		const id = this.documentId();
		if (!id) return;
		const content = this.toContent(sample, scroller);
		const p = toPagePoint(box, scale, content.x, content.y);
		if (!p) return;
		const onPage = [...this.strokes(box.pageNumber)];
		const r = getEraserRadiusPx() / scale;
		const hitIds = new Set(strokesHitByCircle(onPage, p.x, p.y, r));
		if (hitIds.size === 0) return;
		const contact = this.eraseFrom && eraseContacts.get(this.eraseFrom);
		const removed: InkStroke[] = [];
		const removedAt: number[] = [];
		const inserted: InkStroke[] = [];
		const insertedAt: number[] = [];
		const sources = new Map<string, string>();
		const whole = getEraserWholeStrokes();
		let taken = 0;
		for (let at = 0; at < onPage.length; at++) {
			const stroke = onPage[at]!;
			if (!hitIds.has(stroke.id)) continue;
			const pieces = whole ? [] : splitStrokeByCircle(stroke, p.x, p.y, r, newStrokeId);
			if (pieces[0] === stroke) continue;
			removed.push(stroke);
			removedAt.push(at);
			for (const piece of pieces) {
				sources.set(piece.id, stroke.id);
				insertedAt.push(at - taken + inserted.length);
				inserted.push({ ...piece, page: box.pageNumber });
			}
			taken++;
		}
		if (!removed.length) return;
		if (!this.apply(
			{ type: "replace", path: id, removed, removedAt, inserted, insertedAt },
			box.pageNumber,
			"live-page",
			sources
		) || !contact) return;
		const store = this.linkHost()?.store;
		const revision = store?.eraseRevision(id);
		if (contact.revision !== revision) {
			contact.neighbours.clear();
			contact.originals.clear();
			contact.pieces.clear();
			contact.revision = revision;
		}
		let lower: EraseSlot, next = 0;
		const children = new Map<string, InkStroke[]>();
		for (const piece of inserted) {
			const from = sources.get(piece.id)!;
			if (!children.has(from)) children.set(from, []);
			children.get(from)!.push(piece);
		}
		const recut = new Set<string>();
		removed.forEach((stroke, i) => {
			while (next < removedAt[i]!) {
				const lowerId = onPage[next++]!.id;
				const key = contact.pieces.get(lowerId) ?? lowerId;
				const prior = contact.neighbours.get(key);
				if (prior && prior.below === lower) lower = prior;
				else {
					lower = { id: key, below: lower };
					contact.neighbours.set(key, lower);
				}
			}
			const pieces = children.get(stroke.id) ?? [];
			rememberCut(stroke, pieces);
			const from = contact.pieces.get(stroke.id);
			if (from === undefined) {
				contact.originals.set(stroke.id, { stroke, pieces, slot: lower });
			} else {
				const siblings = contact.originals.get(from)!.pieces;
				const at = siblings.findIndex(piece => piece.id === stroke.id);
				siblings.splice(at, 1, ...pieces);
				recut.add(stroke.id);
			}
			for (const piece of pieces) contact.pieces.set(piece.id, from ?? stroke.id);
		});
		if (recut.size) {
			for (const piece of recut) contact.pieces.delete(piece);
			store?.retireErasePieces(id, recut);
		}
	}

	function recordErase(this: PdfInkController, id: string): void {
		const before = this.eraseFrom;
		const contact = before && eraseContacts.get(before);
		if (!before || !contact?.originals.size || contact.revision !== this.linkHost()?.store.eraseRevision(id)) return;
		const after = this.opList();
		const start = new Map(before.map((s, i) => [s.id, i]));
		const end = new Map(after.map((s, i) => [s.id, i]));
		const slots = new Map<string, EraseSlot>(), parents = new Map<string, string>();
		const removed: InkStroke[] = [], inserted: InkStroke[] = [];
		for (const { stroke, pieces, slot } of contact.originals.values()) {
			if (end.has(stroke.id)) continue;
			removed.push(stroke);
			if (!pieces.length) slots.set(stroke.id, slot);
			for (const piece of pieces) {
				const index = end.get(piece.id);
				inserted.push(index === undefined ? piece : after[index]!);
				parents.set(piece.id, stroke.id);
			}
		}
		if (!removed.length) return;
		const following = new Map<string, string>();
		let boundary: string | undefined;
		for (let i = before.length - 2; i >= 0 && slots.size > 0; i--) {
			const here = before[i]!, next = before[i + 1]!;
			if (here.page !== next.page) boundary = next.id;
			if (boundary && slots.has(here.id)) following.set(here.id, boundary);
		}
		eraseSlots.set(removed, { slots, following });
		splitParents.set(inserted, parents);
		const removedAt = removed.map(s => start.get(s.id) ?? before.length);
		const insertedAt = inserted.map(s => end.get(s.id) ?? after.length);
		this.recordOp({ type: "replace", path: id, removed, removedAt, inserted, insertedAt });
	}

export function installPdfInkPenPath(proto: PdfInkController): void {
	installMethods(proto, {
		toContent,
		penDown,
		penRaw,
		drawPredictedTail,
		scaleFor,
		cameraFor,
		drawContact,
		drawHead,
		drawWet,
		opList,
		eraseAt,
		recordErase,
		beginSnapPreview,
		clearSnapPreview,
	});
}
