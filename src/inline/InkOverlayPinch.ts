import { MapMode } from "@codemirror/state";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { contentOriginLeft } from "./ContentOrigin";
import { anchorTop } from "./DocumentTop";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { InkTool } from "../ink/Stroke";
import { anchoredScroll, landingScale, MAX_PINCH_SCALE, MAX_VIEWPORT_LAYOUT, PINCH_GIVE, pinchScale } from "./PinchScale";
import { validCameraScale } from "./ZoomScale";
import { type PreviewPaperEnd } from "./PaperPan";
import { scrollProbeExtent } from "./ScrollProbe";
import { installMethods } from "./InstallMethods";
import { pannedPages, regularZoomBegins, settleHostBlank, settlePaintedHost, type TextLean } from "./InkOverlayPanSettle";
import { CONTENT_ORIGIN_EPSILON, inlineInk, OVERSCROLL_BOUNCE_MS, PAN_DRAG_SCALE_EPS, type InkOverlayPlugin } from "./InkOverlay";
import { oldHeights, underRatio } from "./LineAnchor";
import { heldLineTop, readDrawn } from "./HeldLineTop";
import { linesLeft, noteHeights } from "./InkOverlayMeasureHold";
import { paintBeforeFrame } from "./InkOverlayReload";
import { zoomLands } from "./SeenPicture";
import { slideWaitOver } from "./SlideWaits";
import { noteZoomGesture } from "../diag/InkActionRows";

export const zoomLanded = (o: InkOverlayPlugin): boolean => !!o.standIn && !o.liveFormOff && performance.now() - o.pinchScrollAt < OVERSCROLL_BOUNCE_MS;

type SettleAnchor = { readonly pos: number; readonly top: number; readonly paintScale: number; readonly dpr: number; readonly el?: Element; readonly local?: number; readonly row?: Element; readonly mid?: number; readonly left?: boolean };
const localTop = (o: InkOverlayPlugin, el: Element): number => (el.getBoundingClientRect().top - o.view.contentDOM.getBoundingClientRect().top) / o.cssScale;
const rowMid = (o: InkOverlayPlugin, row: Element): number => localTop(o, row) + row.getBoundingClientRect().height / 2 / o.cssScale;
export const settleAnchorLines = new WeakMap<object, SettleAnchor>();
const claimedLines = new WeakMap<object, SettleAnchor | null>();
const endUnheld = new WeakMap<InkOverlayPlugin, boolean>(), keptEnds = new WeakMap<object, SettleAnchor>();
const ON_INK = 24;
export function keepEnd(o: InkOverlayPlugin, by: object): void {
	const seen = endUnheld.get(o), end = seen !== undefined && !o.canvasMode && !settleAnchorLines.has(by) ? settleAnchorAt(o, Infinity, null) : null;
	if (end && (seen || (end.el && end.el.getBoundingClientRect().bottom > o.view.scrollDOM.getBoundingClientRect().top))) keptEnds.set(by, { ...end, left: linesLeft(o.view) });
}
export function holdEnd(o: InkOverlayPlugin, hold: object): void {
	const end = keptEnds.get(hold);
	if (end && !settleAnchorLines.has(hold) && (end.left || linesLeft(o.view))) settleAnchorLines.set(hold, end);
}
export function heldPlaceFollows(o: InkOverlayPlugin, u: ViewUpdate): void {
	for (const by of [o.pinchAnchor, o.panAnchorHold]) for (const kept of [settleAnchorLines, claimedLines, keptEnds]) {
		const held = by && kept.get(by), pos = held ? u.changes.mapPos(held.pos, 1, MapMode.TrackBefore) : null;
		if (held && pos !== null) kept.set(by, { ...held, pos: u.state.doc.lineAt(pos).from }); else if (held) kept.delete(by);
	}
}
const outAcross = (view: EditorView): boolean => { const text = view.contentDOM.getBoundingClientRect(), pane = view.scrollDOM.getBoundingClientRect(); return text.right <= pane.left || text.left >= pane.right; };
const besideText = new WeakSet<InkOverlayPlugin>();
export function settleAnchorAt(o: InkOverlayPlugin, y: number, x?: number | null): SettleAnchor | null {
	const view = o.view, over = (el: Element): boolean => { const r = el.getBoundingClientRect(); return y >= r.top && y < r.bottom; };
	let el = view.contentDOM.firstElementChild;
	if (x !== null) endUnheld.delete(o);
	while (el && !over(el)) el = el.nextElementSibling;
	const beside = el && o.canvasMode && outAcross(view);
	if (x !== null) { if (beside) besideText.add(o); else besideText.delete(o); }
	const under = el && !beside || !(el ??= noteEnd(view, y)) ? undefined : x !== null ? hangsAt(o, y, el, x) : o.canvasMode ? null : undefined;
	if (!el || under === null || !beside && el.classList.contains("cm-gap")) return null;
	const pos = view.lineBlockAt(view.posAtDOM(el)).from, on = under === undefined ? pos : view.lineBlockAt(under).from;
	for (let prev = el.previousElementSibling; prev && view.posAtDOM(prev) >= pos; prev = prev.previousElementSibling) el = prev;
	const paintScale = Number.isFinite(o.cssScale) && o.cssScale > 0 ? o.cssScale : (view.scaleY || 1);
	if (on !== pos) return { pos: on, top: view.lineBlockAt(on).top / (view.scaleY || 1), paintScale, dpr: o.dpr };
	const top = (el.getBoundingClientRect().top - anchorTop(view, o.contentStyle?.paddingTop, o.cssScale)) / paintScale;
	return Number.isFinite(top) ? { pos, top, paintScale, dpr: o.dpr, el, local: localTop(o, el) } : null;
}
function linesForZoom(o: InkOverlayPlugin, y: number, x: number): void {
	const view = o.view, at = view.scrollDOM;
	if (view.inView !== false || o.measureHold || oldHeights.has(view)) return;
	const { from, to } = view.viewport, pane = at.getBoundingClientRect(), top = view.documentTop;
	if (!(from > 0 && top + view.lineBlockAt(from).top > pane.top) && !(to < view.state.doc.length && top + view.lineBlockAt(to).bottom < pane.bottom)) return;
	const held = settleAnchorAt(o, y, x), was = held ? heldLineTop(o, held).top : 0;
	if (!o.measureOutOfPane(false, true)) return;
	const off = held ? heldLineTop(o, held).top - was : 0;
	if (off !== 0) o.setViewportScroll(at.scrollLeft + (o.scrollResidual?.x ?? 0), at.scrollTop + (o.scrollResidual?.y ?? 0) + off);
	o.syncCamera(); paintBeforeFrame(o);
}
function followHeldBlock(o: InkOverlayPlugin): number {
	const a = o.pinchAnchor, held = a ? settleAnchorLines.get(a) : undefined;
	if (!a || a.contentTopLocal === null || !held?.el?.isConnected) return 0;
	const local = localTop(o, held.el), moved = local - (held.local ?? local), page = held.row && held.mid !== undefined ? rowMid(o, held.row) - held.mid : moved;
	if (!Number.isFinite(moved + page)) return 0;
	a.contentTopLocal -= page * o.cssScale / o.pinchScaleNow;
	settleAnchorLines.set(a, { ...held, local, top: held.top + moved, paintScale: Math.max(held.paintScale, o.cssScale) });
	if (o.liveForm) o.previewInkOffsetY = (o.previewInkOffsetY || 0) + moved;
	return page;
}

const TEXT_LEAN = 0.00065;
function textLean(o: InkOverlayPlugin): TextLean | null {
	const k = o.cssScale, by = TEXT_LEAN / o.pinchScaleNow;
	if (!(by > 0 && k > 0)) return null;
	const middle = (el: Element | null | undefined): number => { const r = el?.getBoundingClientRect?.(); return r ? r.left + r.width / 2 : NaN; };
	const column = middle(o.view.contentDOM), down = (el: Element | null | undefined): number => by * (middle(el) - column) / k || 0;
	return { by, text: down(o.panSizer()), gutters: down(o.panGuttersEl) };
}

function noteEnd(view: EditorView, y: number): Element | null {
	const last = view.contentDOM.lastElementChild;
	return last && y >= last.getBoundingClientRect().bottom && view.lineBlockAt(view.posAtDOM(last)).to >= view.state.doc.length ? last : null;
}

function hangsAt(o: InkOverlayPlugin, y: number, end: Element, x?: number): number | null {
	const path = o.filePath(), doc = o.view.state.doc;
	if (!path) return doc.length;
	const r = o.view.scrollDOM.getBoundingClientRect(), page = (x: number, y: number) => o.camera.screenToWorld((x - o.lastSyncRectLeft) / o.cssScale, (y - o.lastSyncRectTop) / o.cssScale);
	const a = page(r.left, r.top), b = page(r.right, r.bottom), at = page(x ?? (r.left + r.right) / 2, y), strokes = inlineInk.strokes(path);
	const e = end.getBoundingClientRect(), l = page(e.left, e.bottom), m = page(e.right, e.bottom);
	const text = l.y > a.y && l.x < b.x && m.x > a.x ? Math.hypot(Math.max(l.x - at.x, 0, at.x - m.x), at.y - l.y) : Infinity;
	let least = text, near = -1;
	[...strokes.map(s => s.bbox), ...inlineInk.images(path)].forEach((t, i) => {
		const top = t.y + (strokes[i] ? o.lineAnchorDy(strokes[i]) : 0), far = Math.hypot(Math.max(t.x - at.x, 0, at.x - t.x - t.width), Math.max(top - at.y, 0, at.y - top - t.height));
		if (far < least && t.x < b.x && t.x + t.width > a.x && top < b.y && top + t.height > a.y) { least = far; near = i; }
	});
	const beside = y < e.bottom;
	if (near < 0 && beside) return null;
	const s = strokes[near], line = s?.lineAnchor, words = s && [...o.lineAnchors.follow.groups()].find(g => g.strokeIds.includes(s.id))?.target.from;
	if (near < 0 || words !== undefined) return Math.min(words ?? doc.length, doc.length);
	if (line && underRatio(line, o.lineAnchors.sig) && line.line <= doc.lines) return doc.line(line.line).from;
	if (least >= ON_INK && !beside) endUnheld.set(o, text < Infinity);
	return null;
}

export const STICKY_100_RATIO = 0.08;
const sticky100 = new WeakSet<InkOverlayPlugin>();

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		pinch(phase: "start" | "move" | "end", ratio: number, centroid: { x: number; y: number }): void;
		cancelZoomPreview(leaving?: boolean): void;
		flushPinch(settle: boolean): void;
		applyPinchScale(next: number, settle: boolean): void;
		landLiveForm(): number;
		columnLocalAt(scale: number): number | null;
		contentTopLocalAt(scale: number): number | null;
		rasterPanTarget(): { x: number; y: number };
		bakeCanCarry(): boolean;
		rasterPanNeedsBake(): boolean;
		restorePinchLayers(): void;
		markCommittedPaint(tool: InkTool): void;
		unpanX(value: number | null): number | null;
		documentTopUnpanned(): number;
		captureRasterColumn(scale: number): void;
		applyPreviewInkOffset(next: number): void;
		writeInkLayerTransform(): void;
		inkLayerX(): number;
		inkLayerY(): number;
		onContentResize(width?: number): void;
		endPreviewPaper(reason: PreviewPaperEnd): void;
		panSizer(): HTMLElement | null;
		clearPreviewInkOffset(): void;
		pageContentWidth(): number;
	}
}

	function pinch(this: InkOverlayPlugin,
		phase: "start" | "move" | "end",
		ratio: number,
		centroid: { x: number; y: number }
	): void {
		if (this.retiring) return;
		if (!this.noteZoomOn()) return;
		if (this.pinchGive && !this.pinchGive.stepping) {
			if (phase === "move") return;
			if (phase === "end") { if (!this.pinchGive.paused) this.finishPinchGive(); return; }
			if (this.pinchGive.paused && this.getNoteViewportState().busy) return;
			const give = this.pinchGive;
			if (give.raf !== 0) { this.winRef.cancelAnimationFrame(give.raf); give.raf = 0; }
			this.pinchGive = null;
		}
		if (phase === "start") { this.pinchRatioBase = 1; this.pinchLastRatio = 1; }
		else if (phase === "move") { this.pinchLastRatio = ratio; ratio = ratio / (this.pinchRatioBase || 1); }
		if (phase === "start") {
			const wheel = this.wheelZoomRun?.isLive && this.wheelZoomRun.runKind === "wheel";
			if (!wheel && !this.canvasMode && Math.abs(this.pinchScaleNow - 1) < 1e-9) sticky100.add(this);
			else sticky100.delete(this);
		} else if (phase === "move" && sticky100.has(this)) {
			const past = Math.abs(ratio - 1) >= STICKY_100_RATIO, held = 1 + Math.sign(ratio - 1) * STICKY_100_RATIO;
			if (past) { sticky100.delete(this); this.pinchRatioBase *= held; }
			ratio = past ? ratio / held : 1;
		}
		if (phase === "start") {
			if(this.getNoteViewportState().busy) return;
			if (!this.canvasMode && this.noteCameraRestore) {
				this.noteCameraRestore = null;
				this.restoreWhenSized = false;
			}
			this.cancelOverscrollBounce();
			slideWaitOver(this);
			regularZoomBegins(this);
			this.retirePanSettle("a new pinch");
			linesForZoom(this, centroid.y, centroid.x);
			this.hideBlankPinchLayers();
			this.viewportGeneration++;
			this.pinchRefScale = this.pinchScaleNow;
			if (diagnosticsEnabled()) noteZoomGesture(this, this.wheelZoomRun.isLive ? this.wheelZoomRun.runKind : "pinch");
			const scroller = this.view.scrollDOM;
			const rect = scroller.getBoundingClientRect();
			this.previewPanEngaged = false;
			const columnLocal = this.columnLocalAt(this.pinchScaleNow);
			const origin = this.previewHostOrigin;
			const contentTopLocal = this.contentTopLocalAt(this.pinchScaleNow);
			this.pinchStartPan.x = this.viewportPan?.x ?? 0; this.pinchStartPan.y = this.viewportPan?.y ?? 0;
			this.pinchBand.history.length = 0;
			this.pinchBand.lastPan.x = this.pinchStartPan.x; this.pinchBand.lastPan.y = this.pinchStartPan.y;
			this.pinchPaintedTarget = null;
			this.pinchPaintedValid = false;
			const outer = this.viewportLayout?.externalScale ?? 1;
			const pageInset = this.pinchScaleNow < 1 && !this.canvasMode && columnLocal !== null
				? columnLocal + (scroller.scrollLeft - (this.zoomCentre ?? 0)) * outer : null;
			this.pinchAnchor = {
				scrollLeft: scroller.scrollLeft,
				scrollTop: scroller.scrollTop,
				offsetX: centroid.x - rect.left,
				offsetY: centroid.y - rect.top,
				focalX: centroid.x,
				focalY: centroid.y,
				hostLeft: (origin?.valid ? origin.left : rect.left) + this.panX(),
				hostTop: (origin?.valid ? origin.top : rect.top) + this.panY(),
				columnLocal,
				contentTopLocal,
				fromScale: this.pinchScaleNow,
				pageInset: Number.isFinite(pageInset) ? pageInset : null,
				constraint: { clientX: centroid.x, clientY: centroid.y, offsetX: 0, offsetY: 0, geometry: null },
			};
			const held = settleAnchorAt(this, centroid.y, centroid.x);
			if (held) settleAnchorLines.set(this.pinchAnchor, held);
			if (noteEnd(this.view, centroid.y)) claimedLines.set(this.pinchAnchor, settleAnchorAt(this, centroid.y, null));
			if (this.panSizer() && this.prepareViewportLayout()) {
				this.refreshPinchConstraint(columnLocal, contentTopLocal);
				this.followHeldScroll();
			}
			return;
		}
		const anchor = this.pinchAnchor;
		const constraint = anchor?.constraint;
		const targetMoved = !!anchor && Number.isFinite(centroid.x) && Number.isFinite(centroid.y) &&
			(centroid.x !== (constraint?.clientX ?? anchor.targetX ?? anchor.focalX) || centroid.y !== (constraint?.clientY ?? anchor.targetY ?? anchor.focalY));
		const landPainted = phase === "end" && !!anchor && this.pinchPreview && this.pinchPaintedValid && !this.pinchGiveEnding;
		if (phase === "end" && anchor && this.pinchPreview) zoomLands(this, (this.router?.claimY ?? null) === null && !this.pinchGiveEnding ? settleAnchorLines.get(anchor)?.pos ?? -1 : null);
		if (landPainted) {
			this.pinchPending = null;
			if (constraint) {
				constraint.clientX = this.pinchPaintedX; constraint.clientY = this.pinchPaintedY;
				constraint.offsetX = this.pinchPaintedOffsetX; constraint.offsetY = this.pinchPaintedOffsetY;
			} else { anchor.targetX = this.pinchPaintedX; anchor.targetY = this.pinchPaintedY; }
		}
		let landsFrame = landPainted;
		let next = phase === "end" ? this.pinchPending?.next ?? this.pinchScaleNow : pinchScale(this.pinchRefScale ?? this.pinchScaleNow, ratio, this.zoomFloor, true);
		if (phase === "end" && anchor && this.pinchRefScale !== null && this.pinchGive === null) {
			const land = landingScale(this.pinchRefScale, next, this.zoomFloor, this.canvasMode);
			if (Number.isFinite(land) && Math.abs(land - next) > 1e-9) {
				if (this.pinchPreview) {
					if (next > MAX_PINCH_SCALE) { this.startPinchGive(next, land, landPainted ? { x: this.pinchPaintedX, y: this.pinchPaintedY } : centroid); return; }
					const seen = constraint?.geometry, s = this.view.scrollDOM;
					if (constraint && !landPainted && Number.isFinite(centroid.x) && Number.isFinite(centroid.y)) { constraint.clientX = centroid.x; constraint.clientY = centroid.y; }
					if (constraint && seen && this.canvasMode) {
						constraint.clientX -= (s.scrollLeft - seen.scrollLeft) * this.cssScale;
						constraint.clientY -= (s.scrollTop - seen.scrollTop) * this.cssScale;
					}
					this.applyPinchScale(land, false);
					landsFrame = this.pinchPaintedValid;
				}
				this.pinchPending = { next: land };
				next = land;
			}
		}
		if (landsFrame) this.reducePinchConstraint(next, true);
		else if (anchor && Number.isFinite(centroid.x) && Number.isFinite(centroid.y)) {
			if (constraint) { constraint.clientX = centroid.x; constraint.clientY = centroid.y; }
			else { anchor.targetX = centroid.x; anchor.targetY = centroid.y; }
			this.reducePinchConstraint(next, phase === "end");
		}
		if (phase === "end") {
			if (landsFrame) this.pinchPending = { next };
			else if (targetMoved && this.pinchPending === null) this.pinchPending = { next: this.pinchScaleNow };
			if (this.pinchRaf !== 0) {
				this.winRef.cancelAnimationFrame(this.pinchRaf);
				this.pinchRaf = 0;
				this.clearDeferredRepaint();
			}
			try {
				this.flushPinch(true);
			} finally {
				finishPreview.call(this);
			}
			return;
		}
		if (this.pinchRefScale === null || this.pinchAnchor === null) return;
		if (next === this.pinchScaleNow && this.pinchPending === null && !targetMoved) return;
		this.pinchPending = { next };
		if (this.pinchRaf === 0) {
			this.pinchRaf = this.winRef.requestAnimationFrame(() => {
				this.pinchRaf = 0;
				this.flushPinch(false);
			});
		}
	}

	function cancelZoomPreview(this: InkOverlayPlugin, leaving = false): void {
		if (this.wheelZoomRun?.isLive || this.wheelZoomTimer) this.cancelWheelZoomRun();
		const give = this.pinchGive;
		if (give?.raf) this.winRef.cancelAnimationFrame(give.raf);
		this.pinchGive = null;
		if (this.pinchRaf) {
			this.winRef.cancelAnimationFrame(this.pinchRaf);
			this.pinchRaf = 0;
			this.clearDeferredRepaint();
		}
		this.pinchPending = null;
		if (this.pinchRefScale != null || this.pinchPreview) {
			if (!this.frame?.locked && !this.builder) this.clearPreviewInkOffset();
			finishPreview.call(this, leaving);
		}
		this.takeDownHeldRaster();
	}

	function finishPreview(this: InkOverlayPlugin, leaving = false): void {
		this.restorePinchLayers();
		this.pinchRefScale = null;
		this.pinchAnchor = null;
		this.pinchPreview = false;
		if (this.backingRestored) this.askRestorePass();
		this.pinchPaintedValid = false;
		if (!this.previewPaperHandoff) this.endPreviewPaper("cancel");
		this.previewPaperHandoff = false;
		if (this.paperPanWritten) this.writePaperPan();
		this.releaseMeasures();
		if (this.columnChromeOwed) this.applyColumnHold();
		if (this.viewportStyleDirty) this.scheduleViewportStyleRefresh();
		if (!leaving) this.followPinchEnded();
	}

	function flushPinch(this: InkOverlayPlugin, settle: boolean): void {
		if (!this.container) return;
		const pending = this.pinchPending;
		this.pinchPending = null;
		if (!pending && !settle) return;
		if (pending) this.applyPinchScale(pending.next, settle);
		else if (settle && (this.pinchPreview || this.pinchScaleNow !== this.pinchRasterScale))
			this.applyPinchScale(this.pinchScaleNow, true);
		const anchor = this.pinchAnchor;
		if (!settle && pending && anchor && diagnosticsEnabled())
			this.pinchPaintedTarget = { x: anchor.targetX ?? anchor.focalX, y: anchor.targetY ?? anchor.focalY, scale: pending.next,
				columnLocal: this.previewColumnLocal, geometry: anchor.constraint?.geometry ? { ...anchor.constraint.geometry } : null };
	}

	function applyPinchScale(this: InkOverlayPlugin, next: number, settle: boolean): void {
		const anchor = this.pinchAnchor;
		if (!anchor) return;
		const from = this.pinchRefScale ?? this.pinchScaleNow;
		const external=this.cssScale/this.pinchScaleNow;

		if (settle) {
			const residual = this.scrollResidual;
			keepEnd(this, anchor);
			if (besideText.has(this) && !outAcross(this.view)) {
				const held = settleAnchorAt(this, anchor.targetY ?? anchor.focalY, anchor.targetX ?? anchor.focalX);
				if (held) settleAnchorLines.set(anchor, held); else settleAnchorLines.delete(anchor);
			}
			const lived = this.liveForm, followed = this.landLiveForm();
			const effScale = external * next;
			const pan = this.previewPanEngaged ? this.viewportPan : null;
			this.previewPaintedBlank = this.settleBlank();
			const host = settleHostBlank(this.view);
			this.previewPaintedBlank.y -= followed * effScale; host.y -= followed * effScale;
			settlePaintedHost.set(this, host);
			if (diagnosticsEnabled()) { this.settlePaperT0 = performance.now(); this.traceSettlePaper("settle before commit"); }
			const spendable = !!pan && Number.isFinite(effScale) && effScale > 0;
			const moved = (px: number): number => lived && Math.abs(px) < 1 / 64 ? 0 : px;
			const paintedLeft = anchor.scrollLeft + (residual && residual.left === anchor.scrollLeft ? residual.x : 0);
			const paintedTop = anchor.scrollTop;
			const lost = this.canvasMode ? 0 : Math.max(0, paintedTop - (anchor.constraint?.geometry?.scrollTop ?? paintedTop));
			let nextLeft = spendable && Number.isFinite(pan.x)
				? Math.max(0, paintedLeft - moved(pan.x) / effScale)
				: anchoredScroll(paintedLeft, anchor.offsetX, from*external, next*external);
			let nextTop = Math.max(0, followed + (spendable && Number.isFinite(pan.y)
				? paintedTop - lost - moved(pan.y) / effScale
				: anchoredScroll(paintedTop, anchor.offsetY, from*external, next*external)));
			const geometry = anchor.constraint?.geometry;
			const offset = (focal: number, host: number, local: number | null, target: number,
				origin: number, inset: number | null, measured: boolean, stood: number): number | null => {
				if (!measured || local === null || inset === null) return null;
				const q = (focal - host) / anchor.fromScale - local;
				const result = stood + moved(origin + (q + inset) * next - target - stood * effScale) / effScale;
				return Number.isFinite(result) ? Math.max(0, Math.min(MAX_VIEWPORT_LAYOUT, result)) : null;
			};
			const sx = this.view.scrollDOM.scrollLeft, sy = this.view.scrollDOM.scrollTop;
			const carry = (v: number | null, late: number): number | null =>
				v === null || !Number.isFinite(late) ? v : Math.max(0, Math.min(MAX_VIEWPORT_LAYOUT, v + late));
			const lateX = geometry ? sx - geometry.scrollLeft : 0, lateY = geometry ? sy - geometry.scrollTop : 0;
			const left = carry(this.canvasMode && geometry ? offset(anchor.focalX, anchor.hostLeft, anchor.columnLocal,
				anchor.targetX ?? anchor.focalX, geometry.left, geometry.naturalLeft, geometry.x, geometry.scrollLeft) : null, lateX);
			const top = carry(this.canvasMode && geometry ? offset(anchor.focalY, anchor.hostTop, anchor.contentTopLocal,
				anchor.targetY ?? anchor.focalY, geometry.top, geometry.naturalTop, geometry.y, geometry.scrollTop) : null, lateY);
			if (left !== null) nextLeft = left;
			const reserveLeft = this.leftReserveHeld > 0 ? this.leftReserveHeld : 0;
			nextLeft = Math.max(nextLeft, Math.min(anchor.scrollLeft, reserveLeft));
			if (top !== null) nextTop = top;
			if (diagnosticsEnabled()) { const p = this.pinchPaintedTarget, l = this.viewportLayout, n = (v: number | null | undefined) => v == null ? "-" : v.toFixed(2);
				const tx = anchor.targetX ?? anchor.focalX, ty = anchor.targetY ?? anchor.focalY, dx = p ? tx - p.x : NaN, dy = p ? ty - p.y : NaN;
				scrollProbeExtent(`settle commit path ${left !== null ? "geometry" : "anchor"},${top !== null ? "geometry" : "anchor"} drift ${(sx - anchor.scrollLeft).toFixed(2)},${(sy - anchor.scrollTop).toFixed(2)} late ${lateX.toFixed(2)},${lateY.toFixed(2)} target-painted ${dx.toFixed(2)},${dy.toFixed(2)} screen ${(dx / effScale).toFixed(2)},${(dy / effScale).toFixed(2)} scroller scale ${next.toFixed(4)} painted ${p ? p.scale.toFixed(4) : "-"}`);
				const g = p?.geometry;
				scrollProbeExtent(`settle geom paint gutterScreen ${n(g?.gutterScreen)} naturalLeft ${n(g?.naturalLeft)} naturalTop ${n(g?.naturalTop)} columnLocal ${n(p?.columnLocal)} contentTopLocal ${n(g && g.naturalTop !== null ? g.naturalTop - g.scrollTop * g.external : null)} paneWidth ${n(g?.paneWidth)} paneHeight ${n(g?.paneHeight)} pageWidth ${n(g?.pageWidth)} external ${g ? g.external.toFixed(4) : "-"} scale ${p ? p.scale.toFixed(4) : "-"} scroll ${n(g?.scrollLeft)},${n(g?.scrollTop)}`);
				scrollProbeExtent(`settle geom commit gutterScreen ${n(l?.gutterScreen)} naturalLeft ${n(geometry?.naturalLeft)} naturalTop ${n(geometry?.naturalTop)} columnLocal ${n(anchor.columnLocal)} contentTopLocal ${n(anchor.contentTopLocal)} paneWidth ${n(l?.width)} paneHeight ${n(l?.paneHeight)} pageWidth ${n(this.pageContentWidth())} external ${external.toFixed(4)} scale ${next.toFixed(4)} scroll ${n(sx)},${n(sy)} target ${n(nextLeft)},${n(nextTop)}`); }
			if (this.regularPage && (anchor.constraint?.clientX ?? anchor.focalX) !== anchor.focalX && Math.abs(next / anchor.fromScale - 1) < PAN_DRAG_SCALE_EPS) pannedPages.add(this.regularPage);
			this.previewSettleOwed = true;
			this.pinchPreview = false;
			const painted = external * next, measured = painted > 0.995 && painted < 1.005 ? 1 : painted;
			if (Math.abs(measured - this.view.scaleY) > 0.005) { this.lineAnchors?.transactionRead?.(); readDrawn(this, settleAnchorLines.get(anchor)); }
			noteHeights(this.view);
			this.releaseMeasures();
			this.clearDeferredRepaint();
			this.clearPreviewInkOffset();
			this.panAnchorHold = this.panSizer() ? {
				expansion: this.canvasMode && (left !== null || top !== null) ? {
					left: left ?? this.view.scrollDOM.scrollLeft, top: top ?? this.view.scrollDOM.scrollTop,
				} : null,
				focalX: anchor.focalX, focalY: anchor.focalY, targetX: anchor.targetX, targetY: anchor.targetY,
				hostLeft: anchor.hostLeft, hostTop: anchor.hostTop,
				columnLocal: anchor.columnLocal, contentTopLocal: anchor.contentTopLocal,
				fromScale: anchor.fromScale, scrollLeft: anchor.scrollLeft, scrollTop: anchor.scrollTop, toScale: next,
				generation: this.viewportGeneration + 1, path: this.filePath(), container: this.container,
				left: this.view.scrollDOM.scrollLeft, top: this.view.scrollDOM.scrollTop, ready: false, outcome: "pending", attempts: 0, request: null, issuance: [],
			} : null;
			const fingerLine = this.router?.claimY != null && claimedLines.has(anchor) ? claimedLines.get(anchor) : settleAnchorLines.get(anchor);
			if (this.panAnchorHold && fingerLine) settleAnchorLines.set(this.panAnchorHold, fingerLine);
			const end = this.router?.claimY != null ? undefined : keptEnds.get(anchor);
			if (this.panAnchorHold && end) keptEnds.set(this.panAnchorHold, end);
			this.previewPaperSettling = true;
			let committed = false;
			try { committed = this.commitCameraScale(next, {left:nextLeft,top:nextTop}, this.panAnchorHold); } finally { this.previewPaperSettling = false; }
			if (!committed) { this.endPreviewPaper("cancel"); this.retirePanSettle("the settle commit was refused"); this.clearViewportPan(); return; }
			this.pinchRasterScale = next;
			this.previewPaperHandoff = true;
			if (this.bounceState) this.rebasePreviewPaper();
			else this.endPreviewPaper("settle");
			if (diagnosticsEnabled()) { this.traceSettlePaper("settle after commit"); this.traceSettlePaperFrames(); }
		} else {
			const effective = external * next;
			if (this.frame.locked || this.scaleGeometryValid === false || next > MAX_PINCH_SCALE * PINCH_GIVE ||
				!validCameraScale(next) || !validCameraScale(effective) || !this.prepareViewportLayout()) return;
			const layout = this.viewportLayout!;
			if (!validCameraScale(next, layout.width, layout.height) ||
				![layout.width / next, layout.height / next]
					.every(n => Number.isFinite(n) && n >= 0 && n <= MAX_VIEWPORT_LAYOUT)) return;
			this.holdMeasures();
			if (!this.pinchPreview || this.previewAnchorStale) {
				this.captureRasterColumn(this.pinchScaleNow);
				this.previewAnchorStale = false;
			}
			this.previewSettleOwed = false;
			this.previewPaintedBlank = null;
			const firstFrame = !this.pinchPreview;
			if (firstFrame) this.beginPreviewPaper();
			this.pinchPreview = true;
			this.pinchScrollAt = performance.now();
			const rested = this.zoomFormAt(this.pinchScaleNow);
			if (!this.liveFormOff && (!firstFrame || !this.wheelZoomRun?.isLive || this.wheelZoomRun.runKind !== "wheel")) this.liveForm = true;
			this.pinchScaleNow = next;
			this.cssScale = effective;
			this.scale = effective * this.fontZoom;
			this.router?.cameraTransformChanged();
			this.applyViewportBox(next, true);
			if (this.textLeans) this.writeTextPan();
			if (this.liveForm && rested) followHeldBlock(this);
			if (this.regularPage || (!this.canvasMode && next !== 1)) this.syncRegularPage();
			if (this.previewHostOrigin) this.previewHostOrigin.valid = false;
			this.previewColumnLocal = null;
			this.applyPreviewInkOffset(next);
			const zoomOut = next < anchor.fromScale;
			if (firstFrame) {
				this.putUpHeldRaster();
				this.heldRetryOwed = !this.heldRaster && !zoomOut;
			} else if (this.heldRetryOwed && zoomOut) {
				this.heldRetryOwed = false;
				if (!this.heldRaster) this.putUpHeldRaster(true);
			}
			const contentTopLocal = this.contentTopLocalAt(next);
			const lean = this.liveForm && next < 1 ? textLean(this) : null;
			this.measurePreviewPaperBox(true);
			this.refreshPinchConstraint(this.previewColumnLocal, contentTopLocal);
			this.reducePinchConstraint(next, false);
			this.anchorPanTo(next, anchor, this.previewColumnLocal, contentTopLocal);
			if (this.previewPaperBoxDirty) { this.writePaperPan(); this.previewPaperBoxDirty = false; }
			this.followHeldScroll();
			if (lean) this.writeTextPan(lean);
			const held = anchor.constraint;
			this.pinchPaintedX = held ? held.clientX : anchor.targetX ?? anchor.focalX;
			this.pinchPaintedY = held ? held.clientY : anchor.targetY ?? anchor.focalY;
			this.pinchPaintedOffsetX = held ? held.offsetX : 0;
			this.pinchPaintedOffsetY = held ? held.offsetY : 0;
			this.pinchPaintedValid = true;
		}
		this.refreshPenCursor();
		this.pinchScrollAt = performance.now();
	}

	function landLiveForm(this: InkOverlayPlugin): number {
		if (!this.liveForm) return 0;
		this.liveForm = false;
		if (this.textLeans) this.writeTextPan();
		if (!this.viewportLayout || this.hostTransformScale == null || !this.zoomFormAt(this.pinchScaleNow)) return 0;
		const y = this.router?.claimY, a = this.pinchAnchor, under = a && y != null ? settleAnchorAt(this, y, null) : null;
		const row = y == null ? undefined : Array.from(under?.el?.querySelectorAll("tr") ?? []).find(r => { const at = r.getBoundingClientRect(); return y >= at.top && y < at.bottom; });
		if (a && under) { claimedLines.delete(a); settleAnchorLines.set(a, { ...under, row, mid: row && rowMid(this, row), paintScale: Math.max(under.paintScale, settleAnchorLines.get(a)?.paintScale ?? 0) }); }
		const preview = this.pinchPreview;
		this.pinchPreview = true;
		try { this.applyViewportBox(this.pinchScaleNow, true); } finally { this.pinchPreview = preview; }
		return followHeldBlock(this);
	}

	function columnLocalAt(this: InkOverlayPlugin, scale: number): number | null {
		const host = this.view?.dom;
		if (!host || !this.view?.contentDOM || !validCameraScale(scale)) return null;
		const rect = host.getBoundingClientRect();
		const origin = this.previewHostOrigin;
		if (origin) { origin.left = rect.left; origin.top = rect.top; origin.valid = true; }
		const column = contentOriginLeft(this.view.contentDOM);
		if (column === null) return null;
		const local = (column - this.panX() - rect.left) / scale;
		return Number.isFinite(local) ? local : null;
	}

	function contentTopLocalAt(this: InkOverlayPlugin, scale: number): number | null {
		const content = this.view?.contentDOM, origin = this.previewHostOrigin;
		if (!content || !origin?.valid || !validCameraScale(scale)) return null;
		const local = (content.getBoundingClientRect().top - this.panY() - origin.top) / scale;
		return Number.isFinite(local) ? local : null;
	}
	function rasterPanTarget(this: InkOverlayPlugin): { x: number; y: number } {
		const k = this.cssScale, from = this.rasterPan ?? { x: 0, y: 0 };
		const x = this.restPanX() / k, y = this.restPanY() / k;
		const backing = this.committedBacking ?? 0;
		if (!(backing > 0) || !Number.isFinite(backing)) return { x, y };
		if (!(k < 1) || !this.bakeCanCarry()) return { x, y };
		const sx = from.x + Math.round((x - from.x) * backing) / backing, sy = from.y + Math.round((y - from.y) * backing) / backing;
		if (Math.abs(sx - x) * backing < 1e-3 && Math.abs(sy - y) * backing < 1e-3) return { x, y };
		return this.restPanX() > 0 || this.restPanY() > 0 ? { x: sx, y: sy } : { x, y };
	}
	function bakeCanCarry(this: InkOverlayPlugin): boolean {
		const last = this.lastPaintCam, path = this.filePath();
		return !!last && last.zoom === this.camera.snapshot.zoom && this.paintedStrokeCount === (path ? this.committedStrokes(this.freeStrokes(path)).length : 0);
	}
	function rasterPanNeedsBake(this: InkOverlayPlugin): boolean {
		if (this.frame.locked || this.builder !== null || this.pinchPreview || !Number.isFinite(this.cssScale) || !(this.cssScale > 0)) return false;
		const to = this.rasterPanTarget(), from = this.rasterPan ?? { x: 0, y: 0 };
		return to.x !== from.x || to.y !== from.y;
	}
	function restorePinchLayers(this: InkOverlayPlugin): void {
		if (this.wet) this.wet.beforeWrite = undefined;
		if (this.highlightWet) this.highlightWet.beforeWrite = undefined;
		if (this.tail) this.tail.beforeWrite = undefined;
		if (this.pinchComposite) {
			this.pinchComposite = false;
			const ctx = this.wetCanvas.getContext("2d");
			if (ctx) {
				ctx.save();ctx.setTransform(1,0,0,1,0,0);
				ctx.clearRect(0,0,this.wetCanvas.width,this.wetCanvas.height);ctx.restore();
				this.wet.noteBackingCleared();
			}
		}
		for (const [canvas,visibility] of this.pinchHiddenCanvases ?? []) canvas.style.visibility = visibility;
		this.pinchHiddenCanvases?.clear();
	}
	function markCommittedPaint(this: InkOverlayPlugin, tool: InkTool): void {
		if (this.standIn) this.standIn.mark = null;
		this.restorePinchLayers();
		if (tool === "highlighter") this.highlightBlank = false; else this.committedBlank = false;
	}
	function unpanX(this: InkOverlayPlugin, value: number | null): number | null {
		return value === null ? null : value - this.panX();
	}

	function documentTopUnpanned(this: InkOverlayPlugin): number {
		return anchorTop(this.view, this.contentStyle?.paddingTop, this.cssScale) - this.panY();
	}

	function captureRasterColumn(this: InkOverlayPlugin, scale: number): void {
		this.rasterColumnLocal = this.columnLocalAt(scale);
		this.rasterColumnScroll = this.view?.scrollDOM?.scrollLeft ?? 0;
	}

	function applyPreviewInkOffset(this: InkOverlayPlugin, next: number): void {
		const band = this.inkLayer;
		if (!band || !band.style) return;
		const localNow = this.columnLocalAt(next);
		this.previewColumnLocal = localNow;
		const anchor = this.rasterColumnLocal;
		if (anchor === null || localNow === null) return;
		const scrollNow = this.view?.scrollDOM?.scrollLeft ?? this.rasterColumnScroll;
		const external = this.viewportLayout?.externalScale ?? (Number.isFinite(this.cssScale) && this.pinchScaleNow > 0 ? this.cssScale / this.pinchScaleNow : 1);
		const e = Number.isFinite(external) && external > 0 ? external : 1;
		const dx = (localNow - anchor) / e + (scrollNow - this.rasterColumnScroll);
		if (!Number.isFinite(dx)) return;
		this.previewInkOffset = dx;
		this.writeInkLayerTransform();
	}

	function writeInkLayerTransform(this: InkOverlayPlugin): void {
		const layer = this.inkLayer;
		if (!layer?.style) return;
		const x = this.inkLayerX(), y = this.inkLayerY();
		layer.style.transform = x === 0 && y === 0 ? "" : `translate(${x}px,${y}px)`;
		if (this.heldRaster) this.writeHeldRaster(x, y);
		this.releaseWetIfIdle();
	}

	function inkLayerX(this: InkOverlayPlugin): number {
		const k = this.cssScale;
		return this.previewInkOffset + this.panX() * (Number.isFinite(k) && k > 0 ? 1 / k : 0) - (this.rasterPan?.x ?? 0);
	}

	function inkLayerY(this: InkOverlayPlugin): number {
		const k = this.cssScale;
		return (this.previewInkOffsetY || 0) + this.panY() * (Number.isFinite(k) && k > 0 ? 1 / k : 0) - (this.rasterPan?.y ?? 0);
	}

	function onContentResize(this: InkOverlayPlugin, width?: number): void {
		const widthChanged = width !== undefined && width !== this.contentWidthSeen;
		if (widthChanged) {
			this.contentWidthSeen = width;
			if (this.inkAwaitsWidth) this.requestLineSignature();
			else if (this.pinchScaleNow === 1) this.lineSignatureMeasured(this.readLineSignature(this.view));
		}
		if (!this.container || this.frame.locked) return;
		const left = this.lastSyncContentLeft, top = this.lastSyncDocumentTop, scale = this.scale;
		const asked = this.lastScrollAskAt;
		this.syncCamera();
		const moved =
			Math.abs(this.lastSyncContentLeft - left) > CONTENT_ORIGIN_EPSILON ||
			Math.abs(this.lastSyncDocumentTop - top) > CONTENT_ORIGIN_EPSILON ||
			this.scale !== scale;
		if (this.paperGridBox) this.syncGridPaperBox();
		if (this.pageGuideBox) this.syncPageGuideBox();
		this.scheduleRepaint(moved ? "content-resize" : "scroll");
		if (zoomLanded(this)) this.lastScrollAskAt = asked;
		if (widthChanged) this.followMeasureNow();
	}

	function endPreviewPaper(this: InkOverlayPlugin, reason: PreviewPaperEnd): void {
		this.markPageGuidesPreview(false);
		const h = this.heldRaster;
		if (h && !this.pinchPreview && Math.abs(this.pinchScaleNow - h.rasterScale) <= h.rasterScale * 1e-9) this.takeDownHeldRaster();
		const el = this.previewPaperEl;
		if (!el) return;
		this.previewPaperEl = null;
		this.previewPaperBox = null;
		this.previewPaperInset = "";
		this.previewPaperTransform = "";
		this.paperScrollLeft = Number.NaN;
		this.paperScrollTop = Number.NaN;
		this.previewPaperEnded = reason;
		el.remove();
		this.view?.scrollDOM?.classList.remove("handwriting-paper-previewing");
		this.paperPanWritten = null;
		this.writePaperPan();
	}

	function panSizer(this: InkOverlayPlugin): HTMLElement | null {
		const cached = this.panSizerEl;
		if (cached && cached.isConnected) return cached;
		const found = this.view?.dom?.querySelector?.<HTMLElement>(".cm-sizer");
		this.panSizerEl = found && found.style ? found : null;
		return this.panSizerEl;
	}

	function clearPreviewInkOffset(this: InkOverlayPlugin): void {
		if (this.previewInkOffset === 0 && !this.previewInkOffsetY) return;
		this.previewInkOffset = 0;
		this.previewInkOffsetY = 0;
		this.writeInkLayerTransform();
	}

	function pageContentWidth(this: InkOverlayPlugin): number {
		return Math.max(this.viewportLayout?.columnBox ?? 0, this.pageInkX * this.fontZoom);
	}

export function installPinch(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		pinch,
		cancelZoomPreview,
		flushPinch,
		applyPinchScale,
		landLiveForm,
		columnLocalAt,
		contentTopLocalAt,
		rasterPanTarget,
		bakeCanCarry,
		rasterPanNeedsBake,
		restorePinchLayers,
		markCommittedPaint,
		unpanX,
		documentTopUnpanned,
		captureRasterColumn,
		applyPreviewInkOffset,
		writeInkLayerTransform,
		inkLayerX,
		inkLayerY,
		onContentResize,
		endPreviewPaper,
		panSizer,
		clearPreviewInkOffset,
		pageContentWidth,
	});
}
