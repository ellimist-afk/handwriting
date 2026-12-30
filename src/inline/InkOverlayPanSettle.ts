import { installMethods } from "./InstallMethods";
import type { SelectionRange } from "@codemirror/state";
import { contentOriginLeft } from "./ContentOrigin";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { MAX_VIEWPORT_LAYOUT } from "./PinchScale";
import { validCameraScale } from "./ZoomScale";
import { surfaceExtents } from "./SurfaceExtent";
import { scrollProbeExtent } from "./ScrollProbe";
import { settleLineApplied } from "./InkOverlayZoomApi";
import { type InlinePenRouter, ownsNativeFallout } from "./InlinePenRouter";
import { tr } from "./InlinePenRouterTrace";
import { scrollClaimText } from "./InkOverlayReload";

export const SCROLL_FOREIGN_ROW = "scroll-request-foreign";
const ROW_LIFT_TAIL_MS = 350;
const rowedRequests = new WeakSet<object>();

const settlePaintedBefore = new WeakMap<object, { x: number; y: number }>();
export const settlePaintedHost = new WeakMap<object, { x: number; y: number }>();
export function settleHostBlank(view: { contentDOM: HTMLElement; scrollDOM: HTMLElement; dom: HTMLElement }): { x: number; y: number } {
	const content = view.contentDOM.getBoundingClientRect(), host = (view.dom.parentElement ?? view.scrollDOM).getBoundingClientRect();
	return { x: content.left - host.left, y: content.top - host.top };
}
import { PAN_MIN_VISIBLE_PX, PAN_DRAG_SCALE_EPS, PAN_DRAG_FRAME_EPS, PAN_DRAG_WINDOW, PAN_FIT_SLACK_PX, PAN_SETTLE_ZOOM_BAND, OVERSCROLL_GIVE_PX, gutterPanMode, inlineInk, onDeviceGrid, type InkOverlayPlugin } from "./InkOverlay";
import { slideNow } from "./SlideWaits";
import { Direction } from "@codemirror/view";
import { paperRowPx } from "./PaperPlan";
import { pageImages } from "../images/NoteImageSelection";

const caughtPages = new WeakMap<InkOverlayPlugin, { nearX: number; farX: number; nearY: number; farY: number }>();

export function regularPanBounds(o: InkOverlayPlugin, k = o.pinchScaleNow, path?: string) {
	const page = o.regularPage, layout = o.viewportLayout;
	if (o.canvasMode || !(k > 1) || !page || !layout || page.path !== (path ?? o.filePath())) return null;
	const scale = layout.externalScale * k, s = o.view.scrollDOM, r = o.scrollResidual;
	const width = layout.width * layout.externalScale - layout.gutterScreen, height = layout.height * layout.externalScale;
	if (!(width > 0 && height > 0 && scale > 0 && page.width > 0 && page.height > 0)) return null;
	const gap = (span: number) => Math.min(64, span / 12) * Math.min(1, (k - 1) * 4);
	const gx = gap(width), gy = gap(height);
	const left = (s.scrollLeft + (r?.left === s.scrollLeft ? r.x : 0)) * scale;
	const top = (s.scrollTop + (r?.top === s.scrollTop ? r.y : 0)) * scale;
	const shiftX = o.pageShiftAt(k) * scale;
	const farX = Math.max(0, page.width * scale + shiftX - width) + gx;
	const farY = Math.max(0, page.height * scale - height) + gy;
	const homeX = o.blockReachAt(k) * scale, nearX = Math.max(homeX, -shiftX);
	const caught = caughtPages.get(o), past = (give: number, stood = 0) => give > 0 && stood > give + 0.5 ? stood : give;
	return { left, top, scale, gx, gy, farX, farY, nearX, homeX, shiftX,
		x: (x: number, give = 0) => Math.max(left - farX - past(give, caught?.farX), Math.min(left + nearX + gx + past(give, caught?.nearX), x)),
		y: (y: number, give = 0) => Math.max(top - farY - past(give, caught?.farY), Math.min(top + gy + past(give, caught?.nearY), y)) };
}

export const pannedPages = new WeakSet<object>();

const besideInk = new WeakMap<object, object>();

function standsX(o: InkOverlayPlugin, b: NonNullable<ReturnType<typeof regularPanBounds>>, x: number): number {
	const page = o.regularPage!;
	return pannedPages.has(page) || besideInk.has(page) ? b.x(x) : Math.min(b.x(x), b.left + b.homeX + b.gx);
}

function showsLeftOfText(o: InkOverlayPlugin, b: NonNullable<ReturnType<typeof regularPanBounds>>, x: number, y: number): boolean {
	const path = o.filePath(), scale = b.scale * o.fontZoom, line = paperRowPx(o.contentStyle?.lineHeight, o.view.defaultLineHeight) / o.fontZoom;
	if (!path || !(scale > 0) || !(line > 0) || o.view.textDirection !== Direction.LTR) return false;
	const s = o.view.scrollDOM, pane = s.getBoundingClientRect(), left = o.columnLeft() + x - pane.left, top = o.documentTopUnpanned() + y - pane.top;
	const shows = (box: { x: number; y: number; width: number; height: number }): boolean => box.x <= -line
		&& left + box.x * scale < s.clientWidth * b.scale && left + Math.min(0, box.x + box.width) * scale > 0
		&& top + box.y * scale < s.clientHeight * b.scale && top + (box.y + box.height) * scale > 0;
	if (pageImages(o, inlineInk).some(shows)) return true;
	return o.inkReach(path).left >= line && o.noteStrokes(path).some(({ bbox, points }) => {
		if (!shows(bbox)) return false;
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
		for (const p of points) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
		return shows({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
	});
}

export function regularRestX(o: InkOverlayPlugin, b: NonNullable<ReturnType<typeof regularPanBounds>>, x: number, y = o.viewportPan.y, zoom?: object): number {
	const page = o.regularPage!, by = besideInk.get(page);
	if (zoom ? by !== zoom : !by) {
		if (!pannedPages.has(page) && b.x(x) - (b.left + b.homeX + b.gx) >= 1 && showsLeftOfText(o, b, x, y)) besideInk.set(page, zoom ?? o);
		else besideInk.delete(page);
	}
	return standsX(o, b, x);
}

export function stepFromHere(o: InkOverlayPlugin, next: number): boolean {
	const b = next > 1 ? regularPanBounds(o) : null;
	if (!b || !showsLeftOfText(o, b, o.panX(), o.panY())) return false;
	o.cancelOverscrollBounce();
	pannedPages.delete(o.regularPage!);
	return true;
}

export function regularZoomBegins(o: InkOverlayPlugin): void {
	const b = regularPanBounds(o), page = o.regularPage;
	if (page && !(b && o.panX() - b.left - b.homeX > 2 * b.gx)) pannedPages.delete(page);
}

export function catchRegularPage(o: InkOverlayPlugin, b: NonNullable<ReturnType<typeof regularPanBounds>>): void {
	const x = o.panX(), y = o.panY();
	caughtPages.set(o, { nearX: x - b.left - b.nearX - b.gx, farX: b.left - b.farX - x, nearY: y - b.top - b.gy, farY: b.top - b.farY - y });
}

export function scrollUnderGlide(o: InkOverlayPlugin, b: NonNullable<ReturnType<typeof regularPanBounds>>, dx: number, dy: number): void {
	const pan = o.viewportPan, glide = o.bounceOffset, { x, y } = glide;
	const left = (b.left - pan.x + dx) / b.scale, top = (b.top - pan.y + dy) / b.scale;
	glide.x = Math.min(0, x); glide.y = Math.min(0, y);
	pan.x = 0; pan.y = 0;
	o.writeViewportPan();
	placeRegularCamera(o, left, top);
	glide.x = x; glide.y = y;
	o.writeViewportPan();
}

export function restInNewPane(o: InkOverlayPlugin): void {
	if (o.panAnchorHold || o.bounceState || o.router?.isStroking || o.router?.hasActiveNavigation || o.router?.touchPos?.size) return;
	o.syncRegularPage();
	const b = regularPanBounds(o);
	if (!b || slideNow(o)) return;
	const pan = o.viewportPan, x = standsX(o, b, pan.x);
	if (x !== pan.x) placeRegularCamera(o, (b.left - x) / b.scale, (b.top - pan.y) / b.scale);
}

export function placeRegularCamera(o: InkOverlayPlugin, left: number, top: number, bottomGap?: number): void {
	const b = regularPanBounds(o);
	if (!b) return;
	const x = Math.max(-b.nearX - b.gx, Math.min(b.farX, left * b.scale));
	const target = bottomGap === undefined ? top * b.scale : b.farY - b.gy + bottomGap;
	const y = Math.max(-b.gy, Math.min(b.farY, target));
	o.setViewportScroll(Math.max(0, Math.round(x / b.scale)), Math.max(0, Math.round(y / b.scale)));
	const now = regularPanBounds(o)!;
	if (now.left < x || now.top < y) {
		o.viewportPan.x = now.left < x ? -x : now.left - x;
		o.viewportPan.y = now.top < y ? -y : now.top - y;
		o.writeViewportPan();
	}
	const kept = regularPanBounds(o)!;
	o.viewportPan.x = kept.left - x;
	o.viewportPan.y = kept.top - y;
	o.writeViewportPan();
}

interface LiveStand { k: number; x: number; y: number; nearX: number; farX: number; nearY: number; farY: number }
const liveStands = new WeakMap<object, LiveStand>();

export function liveEdgeRoom(o: InkOverlayPlugin, a: { fromScale: number; focalX: number; focalY: number }, give: number): { nearX: number; farX: number; nearY: number; farY: number } | null {
	let last = liveStands.get(a);
	if (!last && a.fromScale > 1) {
		const b = regularPanBounds(o, a.fromScale), pan = o.pinchStartPan;
		if (b && pan) liveStands.set(a, last = { k: a.fromScale, x: a.focalX, y: a.focalY,
			nearX: pan.x - b.left - b.nearX - b.gx, farX: b.left - b.farX - pan.x, nearY: pan.y - b.top - b.gy, farY: b.top - b.farY - pan.y });
	}
	if (!((last?.k ?? a.fromScale) > 1)) return null;
	return { nearX: Math.max(give, last?.nearX ?? 0), farX: Math.max(give, last?.farX ?? 0), nearY: Math.max(give, last?.nearY ?? 0), farY: Math.max(give, last?.farY ?? 0) };
}

function smallPageRange(o: InkOverlayPlugin, k: number, foot: number): { x0: number; x1: number; y0: number; y1: number } | null {
	const layout = o.viewportLayout, path = o.filePath();
	if (o.canvasMode || k > 1 || !layout || !path) return null;
	const page = o.regularPage?.path === path ? o.regularPage : null, scale = layout.externalScale * k, s = o.view.scrollDOM, r = o.scrollResidual;
	const width = layout.width * layout.externalScale - layout.gutterScreen, height = layout.height * layout.externalScale;
	const across = (page ? page.width : o.regularPageWidth(path)) * scale, down = page ? page.height * scale : Math.max(height, foot);
	const left = (s.scrollLeft + (r?.left === s.scrollLeft ? r.x : 0) - (o.zoomCentre ?? 0)) * scale;
	const x1 = left + Math.max(0, width - across) / 2, y1 = (s.scrollTop + (r?.top === s.scrollTop ? r.y : 0)) * scale;
	const range = { x0: x1 - Math.max(0, across - width), x1, y0: y1 - Math.max(0, down - height), y1 };
	return across > 0 && down > 0 && [range.x0, range.x1, range.y0, range.y1].every(Number.isFinite) ? range : null;
}

export function writeLivePan(o: InkOverlayPlugin, x: number, y: number, left: number, top: number, scale: number): void {
	const pan = o.viewportPan, s = o.view.scrollDOM, fallX = pan.x - x, fallY = pan.y - y;
	const shortX = left > 0 && fallX > 0 && (s.scrollWidth - s.clientWidth - left - 1) * scale < fallX;
	const shortY = top > 0 && fallY > 0 && (s.scrollHeight - s.clientHeight - top - 1) * scale < fallY;
	pan.x = shortX ? x - left * scale : x;
	pan.y = shortY ? y - top * scale : y;
	o.writeViewportPan();
	if (!shortX && !shortY) return;
	const keptLeft = s.scrollLeft, keptTop = s.scrollTop;
	const read = o.canvasMode ? null : o.pinchAnchor?.constraint?.geometry;
	if (read) read.scrollTop = keptTop;
	pan.x = x + (keptLeft - left) * scale;
	pan.y = y + (keptTop - top) * scale;
	if (o.previewPaperEl) { o.paperScrollLeft = keptLeft; o.paperScrollTop = keptTop; }
	if (o.heldRaster) o.heldRaster.scroll = { x: keptLeft, y: keptTop };
	o.writeViewportPan();
}

export function canvasNearX(o: InkOverlayPlugin, k = o.pinchScaleNow): number {
	const layout = o.viewportLayout;
	if (!o.canvasMode || !(k > 1) || !layout || !(layout.externalScale > 0) || typeof o.blockShiftStart !== "number") return 0;
	const near = o.blockReachAt(k) * layout.externalScale * k;
	return Number.isFinite(near) && near > 0 ? near : 0;
}

export function wheelCanvasReach(o: InkOverlayPlugin, e: WheelEvent): boolean {
	const near = canvasNearX(o), layout = o.viewportLayout, pan = o.viewportPan;
	if (!(near > 0) || !layout || !pan) return false;
	const s = o.view.scrollDOM, scale = layout.externalScale * o.pinchScaleNow;
	const horizontal = e.shiftKey && !e.deltaX;
	const unit = (span: number) => (e.deltaMode === 2 ? span : e.deltaMode === 1 ? o.view.defaultLineHeight : 1);
	const dx = (horizontal ? e.deltaY : e.deltaX) * unit(s.clientWidth), dy = (horizontal ? 0 : e.deltaY) * unit(s.clientHeight);
	if (!dx || !Number.isFinite(dx) || !Number.isFinite(dy)) return false;
	const r = o.scrollResidual, at = s.scrollLeft + (r?.left === s.scrollLeft ? r.x : 0);
	const to = Math.min(Math.max(0, s.scrollWidth - s.clientWidth), Math.max(-near / scale, at - o.panX() / scale + dx));
	if (to >= 0 && !(o.panX() > 0)) return false;
	e.preventDefault();
	o.cancelOverscrollBounce();
	s.scrollLeft = Math.max(0, Math.round(to));
	if (dy) s.scrollTop += dy;
	pan.x = (s.scrollLeft - to) * scale;
	o.writeViewportPan();
	return true;
}

export type TextLean = { readonly by: number; readonly text: number; readonly gutters: number };

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		panFloor(room: number, extent: number): number;
		zoomCentreNow?: number; sizerMarginNow?: number;
		panGuttersCentre?: number | null;
		writeTextPan(lean?: TextLean | null): string;
		writeViewportPan(deferPaper?: boolean): void;
		observeAboveContent(): void;
		anchorPanTo(next: number, a: { focalX: number; focalY: number; targetX?: number; targetY?: number; hostLeft: number; hostTop: number; columnLocal: number | null; contentTopLocal: number | null; fromScale: number; scrollLeft: number; scrollTop: number; pageInset?: number | null; constraint?: { clientX: number; clientY: number; offsetX: number; offsetY: number } | null }, columnLocal: number | null, contentTopLocal?: number | null, settleBound?: boolean, settling?: boolean): void;
		settleBlank(): { x: number; y: number };
		panAxisWindow(size: number, span: number): { fits: boolean; min: number; max: number };
		dragGateReadout(): { dragFrame: boolean; neverZoomed: boolean; steady: boolean; next: number; fromScale: number; fromScaleValid: boolean; rawX: number; cx: number; rawY: number; cy: number; restCeilX: number; startX: number; startY: number; lastX: number; lastY: number; bounded: boolean; settling: boolean; floorX: number; floorY: number };
		panFitReadout(): { fitsX: boolean; fitsY: boolean; contentX: number; contentY: number; viewportX: number; viewportY: number; boundHits: number; boundMaxPx: number };
		reanchorPan(): void;
		ownScrollRange(range: SelectionRange, owner: object): SelectionRange | null;
		consumeViewportScroll(range: SelectionRange, request?: object): boolean;
		ownsPanSettle(hold: NonNullable<InkOverlayPlugin["panAnchorHold"]>): boolean;
		clearViewportPan(): void;
		columnMarginLocal(layout: NonNullable<InkOverlayPlugin["viewportLayout"]>): number | null;
	}
}

export function standsFromLeft(gutters: HTMLElement): boolean {
	return String(gutters.computedStyleMap?.().get("left")) !== "auto";
}

function gutterCounter(o: InkOverlayPlugin, translate: string): string {
	const since = typeof o.panGuttersCentre === "number" ? (o.zoomCentreNow ?? 0) + (o.sizerMarginNow ?? 0) - o.panGuttersCentre : 0;
	return `${since ? `translate(${-since}px,0px) ` : ""}${translate}`.trim();
}

export function writeGutterCounter(o: InkOverlayPlugin): void {
	const mode = o.panGuttersMode, gutters = o.panGuttersEl;
	if (mode?.kind !== "counter" || !gutters?.style || !o.panSizer()?.style?.transform) return;
	const counter = gutterCounter(o, mode.translate);
	if (counter !== o.panGuttersWritten) gutters.style.transform = o.panGuttersWritten = counter;
}

	function panFloor(this: InkOverlayPlugin, room: number, extent: number): number {
		return Math.min(0, room - extent);
	}

	function writeTextPan(this: InkOverlayPlugin, lean: TextLean | null = null): string {
		const k = this.cssScale;
		const s = Number.isFinite(k) && k > 0 ? 1 / k : 0;
		const x = this.panX() * s, y = this.panY() * s;
		const sizer = this.panSizer();
		const translate = x === 0 && y === 0 ? "" : `translate(${x}px,${y}px)`, moved = translate !== "" || lean !== null;
		const leaning = (down: number): string => lean ? `${translate} matrix(1,${lean.by},0,1,0,${down})`.trim() : translate;
		let gutters = this.panGuttersEl;
		if (!gutters?.isConnected) {
			if (gutters?.style && this.panGuttersWritten) gutters.style.removeProperty("transform");
			gutters = this.panGuttersEl = this.view?.scrollDOM?.querySelector?.<HTMLElement>(
				":scope > .cm-gutters, :scope > .cm-sizer > .cm-contentContainer > .cm-gutters") ?? null;
			this.panGuttersWritten = "";
			if (gutters && this.zoomCentreNow) this.writeZoomCentre();
		}
		if (moved && this.panGuttersMode === null && gutters) {
			this.panGuttersMode = gutterPanMode(sizer, gutters, this.view?.scrollDOM);
			this.panGuttersCentre = standsFromLeft(gutters) ? (this.zoomCentreNow ?? 0) + (this.sizerMarginNow ?? 0) : null;
		}
		if (sizer?.style) sizer.style.transform = leaning(lean?.text ?? 0);
		const mode = this.panGuttersMode;
		const gutterTransform = !moved || !mode ? "" : mode.kind === "ride" ? leaning(lean?.gutters ?? 0) : mode.kind === "counter" ? gutterCounter(this, mode.translate) : "";
		if (gutters?.style && gutterTransform !== this.panGuttersWritten) {
			gutters.style.transform = gutterTransform;
			this.panGuttersWritten = gutterTransform;
		}
		if (!moved && !this.liveForm) this.panGuttersMode = null;
		this.textLeans = lean !== null;
		return translate;
	}

	function writeViewportPan(this: InkOverlayPlugin, deferPaper = false): void {
		const translate = this.writeTextPan();
		if (deferPaper) this.previewPaperBoxDirty = true;
		else this.writePaperPan();
		this.writePageGuidePan();
		if (this.regularPage) this.regularPage.el.style.transform = translate;
		this.writeInkLayerTransform();
	}

	function observeAboveContent(this: InkOverlayPlugin): void {
		if (this.aboveContentObserver || typeof ResizeObserver !== "function") return;
		const sizer = this.panSizer();
		const container = this.view?.contentDOM?.parentElement;
		if (!sizer || !container || container.parentElement !== sizer) return;
		const blocks: Element[] = [];
		for (let el = sizer.firstElementChild; el && el !== container; el = el.nextElementSibling) blocks.push(el);
		if (!blocks.length) return;
		this.aboveContentHeights = new WeakMap();
		const observer = new ResizeObserver(entries => {
			let dH = 0;
			for (const entry of entries) {
				const box = entry.borderBoxSize?.[0];
				const height = box ? box.blockSize : entry.contentRect.height;
				const before = this.aboveContentHeights.get(entry.target);
				this.aboveContentHeights.set(entry.target, height);
				if (before !== undefined) dH += height - before;
			}
			if (dH === 0 || !this.pinchPreview) return;
			this.previewInkOffsetY = (this.previewInkOffsetY || 0) + dH;
			this.aboveContentShifts = (this.aboveContentShifts || 0) + 1;
			this.writeInkLayerTransform();
			this.paperRewrapY += dH;
			this.writePaperPan();
		});
		for (const block of blocks) observer.observe(block);
		this.aboveContentObserver = observer;
	}

	function anchorPanTo(this: InkOverlayPlugin,
		next: number,
		a: { focalX: number; focalY: number; targetX?: number; targetY?: number; hostLeft: number; hostTop: number; columnLocal: number | null; contentTopLocal: number | null; fromScale: number; scrollLeft: number; scrollTop: number; pageInset?: number | null; constraint?: { clientX: number; clientY: number; offsetX: number; offsetY: number } | null },
		columnLocal: number | null,
		contentTopLocal?: number | null,
		settleBound = false,
		settling = !this.pinchPreview
	): void {
		if (!validCameraScale(next) || !validCameraScale(a.fromScale)) return;
		if (!this.panSizer()) return;
		const origin = this.previewHostOrigin;
		const pan = this.viewportPan;
		if (!origin?.valid || !pan) return;
		const y = contentTopLocal !== undefined && contentTopLocal !== null && a.contentTopLocal !== null
			? (a.targetY ?? a.focalY) - (origin.top + (contentTopLocal + ((a.focalY - a.hostTop) / a.fromScale - a.contentTopLocal)) * next)
			: (a.targetY ?? a.focalY) - origin.top - (a.focalY - a.hostTop) * (next / a.fromScale);
		const x = columnLocal === null || a.columnLocal === null
			? pan.x
			: (a.targetX ?? a.focalX) - (origin.left + (columnLocal + ((a.focalX - a.hostLeft) / a.fromScale - a.columnLocal)) * next);
		const nativeLeft = this.view.scrollDOM.scrollLeft, nativeTop = this.view.scrollDOM.scrollTop;
		let paperDriftMoved = false;
		if (this.pinchPreview) {
			const outer = this.viewportLayout?.externalScale ?? 1;
			const drift = columnLocal === null || a.columnLocal === null ? 0 : (columnLocal - a.columnLocal + (nativeLeft - a.scrollLeft) * outer) * next;
			paperDriftMoved = Number.isFinite(drift) && drift !== this.paperColumnDrift;
			if (paperDriftMoved) this.paperColumnDrift = drift;
		}
		const layout = this.viewportLayout;
		const bx = layout ? Math.max(0, layout.paneWidth * layout.externalScale - PAN_MIN_VISIBLE_PX) : MAX_VIEWPORT_LAYOUT;
		const by = layout ? Math.max(0, layout.paneHeight * layout.externalScale - PAN_MIN_VISIBLE_PX) : MAX_VIEWPORT_LAYOUT;
		const path = this.filePath(), extent = path ? surfaceExtents.get(path) : { x: 0, y: 0 };
		const effective = layout ? next * layout.externalScale : next;
		const left = columnLocal === null ? 0 : columnLocal * next;
		const top = contentTopLocal == null ? 0 : contentTopLocal * next;
		const width = Math.max(layout?.columnBox ?? 0, extent.x * this.fontZoom) * effective;
		const height = Math.max(this.view.contentHeight / Math.min(1, this.view.scaleY || 1), extent.y * this.fontZoom) * effective;
		const minX = width > 0 ? PAN_MIN_VISIBLE_PX - left - width : -bx;
		const minY = height > 0 ? PAN_MIN_VISIBLE_PX - top - Math.max(height, (layout?.height ?? 0) * effective) : -by;
		if (this.previewPaperEl) { this.paperScrollLeft = nativeLeft; this.paperScrollTop = nativeTop; }
		const spanX = layout ? layout.width * layout.externalScale - layout.gutterScreen : NaN;
		const pageX = this.pageContentWidth() * effective;
		const fitsPageX = (layout?.columnInset ?? false) && pageX > 0 && Number.isFinite(spanX) && pageX <= spanX + PAN_FIT_SLACK_PX;
		const carriesX = fitsPageX;
		const carryWidth = pageX;
		const regular = regularPanBounds(this, next);
		const nearCanvas = canvasNearX(this, next);
		const rightX = !settling || regular ? Number.POSITIVE_INFINITY
			: this.canvasMode ? nativeLeft * effective + nearCanvas
			: carriesX ? Math.max(nativeLeft * effective, -left + Math.max(0, spanX - carryWidth)) : nativeLeft * effective;
		const bottomY = !settling || regular ? Number.POSITIVE_INFINITY : nativeTop * effective;
		const uncappedX = columnLocal !== null && Number.isFinite(nativeLeft)
			? Math.max(this.canvasMode || regular ? (nativeLeft - MAX_VIEWPORT_LAYOUT) * effective : minX, x) : pan.x;
		const uncappedY = contentTopLocal != null && Number.isFinite(nativeTop)
			? Math.max(this.canvasMode || regular ? (nativeTop - MAX_VIEWPORT_LAYOUT) * effective : minY, y) : pan.y;
		const rawX = columnLocal !== null && Number.isFinite(nativeLeft) ? Math.min(rightX, uncappedX) : pan.x;
		const rawY = contentTopLocal != null && Number.isFinite(nativeTop) ? Math.min(bottomY, uncappedY) : pan.y;
		const bounded = settling && columnLocal !== null && contentTopLocal != null;
		const rest = settling && !regular && !this.canvasMode, landing = rest && next === 1;
		const own = rest ? smallPageRange(this, next, top + nativeTop * effective + height) : null;
		const floorX = rest ? Math.max(Math.min(0, own ? own.x0 : -Infinity), this.panFloor(bx + PAN_MIN_VISIBLE_PX, left + width)) : this.panFloor(bx, width);
		const floorY = rest ? this.panFloor(by + PAN_MIN_VISIBLE_PX, top + height) : this.panFloor(by, height);
		this.boundReadout.floorX = floorX; this.boundReadout.floorY = floorY;
		this.boundReadout.bx = bx; this.boundReadout.width = width;
		const give = OVERSCROLL_GIVE_PX * (layout?.externalScale ?? 1);
		let steady = false;
		if (!settling) {
			const h = this.pinchBand.history;
			if (h.length === PAN_DRAG_WINDOW) steady = validCameraScale(h[0]!) && Math.abs(next / h[0]! - 1) < PAN_DRAG_FRAME_EPS;
			h.push(next);
			if (h.length > PAN_DRAG_WINDOW) h.shift();
		}
		const neverZoomed = validCameraScale(a.fromScale) && Math.abs(next / a.fromScale - 1) < PAN_DRAG_SCALE_EPS;
		const dragFrame = !settling && Number.isFinite(give) &&
			columnLocal !== null && contentTopLocal != null && (neverZoomed || steady);
		const restCeilX = dragFrame ? (this.columnRestPan(next, effective) ?? 0) + nearCanvas : 0;
		const startX = Number.isFinite(this.pinchStartPan.x) ? this.pinchStartPan.x : 0;
		const startY = Number.isFinite(this.pinchStartPan.y) ? this.pinchStartPan.y : 0;
		const lastX = this.pinchBand.lastPan.x, lastY = this.pinchBand.lastPan.y;
		const plainX = Math.max(floorX, Math.min(rawX, 0)), plainY = Math.max(floorY, Math.min(rawY, 0));
		const liveFrame = !settling && !this.canvasMode;
		const centred = !this.canvasMode && (this.zoomCentre ?? 0) > 0;
		const back = regular && !settling && a.pageInset != null && columnLocal !== null
			? Math.max(0, (a.pageInset - columnLocal) * next - regular.left + regular.shiftX) : 0;
		const last = liveFrame ? liveStands.get(a) : undefined, room = liveFrame && regular ? liveEdgeRoom(this, a, give) : null;
		const range = liveFrame && dragFrame && !regular ? smallPageRange(this, next, top + nativeTop * effective + height) : null, past = range ? give : 0;
		const stop = (raw: number, stay: number, lo: number, hi: number): number => Math.max(Math.min(lo - past, stay), Math.min(Math.max(hi + past, stay), raw));
		const liveX = (): number => regular ? (room ? Math.max(regular.left - regular.farX - room.farX, Math.min(regular.left + regular.nearX + regular.gx + Math.max(give + back, room.nearX), rawX)) : rawX)
			: dragFrame ? stop(rawX, rawX - ((a.targetX ?? a.focalX) - (last?.x ?? a.focalX)), range ? range.x0 : floorX, range ? range.x1 : 0) : rawX;
		const liveY = (): number => regular ? (room ? Math.max(regular.top - regular.farY - room.farY, Math.min(regular.top + regular.gy + room.nearY, rawY)) : rawY)
			: dragFrame ? stop(rawY, rawY - ((a.targetY ?? a.focalY) - (last?.y ?? a.focalY)), range ? range.y0 : floorY, range ? range.y1 : 0) : rawY;
		const cx = liveFrame ? liveX() : regular ? regularRestX(this, regular, rawX, rawY, neverZoomed ? undefined : a) : bounded ? (centred || landing ? plainX : onDeviceGrid(rawX, this.canvasMode ? Math.min(rawX, nearCanvas) : plainX, this.dpr))
			: dragFrame ? (this.canvasMode ? Math.min(rawX, Math.max(nativeLeft * effective + restCeilX + give, lastX)) : plainX)
			: rawX;
		const cy = liveFrame ? liveY() : regular ? regular.y(rawY) : bounded ? (landing ? plainY : onDeviceGrid(rawY, this.canvasMode ? Math.min(rawY, 0) : plainY, this.dpr))
			: dragFrame ? (this.canvasMode ? Math.min(rawY, Math.max(nativeTop * effective + give, lastY)) : plainY)
			: rawY;
		if (!settling) { this.pinchBand.lastPan.x = cx; this.pinchBand.lastPan.y = cy; }
		this.boundReadout.rawX = rawX; this.boundReadout.cx = cx; this.boundReadout.rawY = rawY; this.boundReadout.cy = cy;
		this.boundReadout.dragFrame = dragFrame; this.boundReadout.neverZoomed = neverZoomed; this.boundReadout.steady = steady;
		this.boundReadout.next = next; this.boundReadout.fromScale = a.fromScale; this.boundReadout.fromScaleValid = validCameraScale(a.fromScale);
		this.boundReadout.restCeilX = restCeilX; this.boundReadout.startX = startX; this.boundReadout.startY = startY;
		this.boundReadout.lastX = lastX; this.boundReadout.lastY = lastY; this.boundReadout.bounded = bounded; this.boundReadout.settling = settling;
		if (bounded) {
			this.notePanBound(cx !== rawX, rawX, cx);
			this.notePanBound(cy !== rawY, rawY, cy);
		}
		if (!Number.isFinite(cx) || !Number.isFinite(cy)) return;
		this.previewPanEngaged = true;
		if (liveFrame) {
			const c = a.constraint;
			if (c) {
				if (columnLocal !== null && a.columnLocal !== null) c.offsetX += cx - x;
				if (contentTopLocal != null) c.offsetY += cy - y;
				a.targetX = c.clientX + c.offsetX; a.targetY = c.clientY + c.offsetY;
			}
			const stand = last ?? { k: 0, x: 0, y: 0, nearX: 0, farX: 0, nearY: 0, farY: 0 };
			stand.k = next; stand.x = a.targetX ?? a.focalX; stand.y = a.targetY ?? a.focalY;
			if (regular) {
				stand.nearX = cx - regular.left - regular.nearX - regular.gx; stand.farX = regular.left - regular.farX - cx;
				stand.nearY = cy - regular.top - regular.gy; stand.farY = regular.top - regular.farY - cy;
			}
			if (!last) liveStands.set(a, stand);
		}
		const owesPreviewEase = settling && this.previewSettleOwed;
		if (settling) this.previewSettleOwed = false;
		const reaim = settling && !owesPreviewEase && settlePaintedBefore.has(a);
		const paintedBefore = owesPreviewEase ? this.previewPaintedBlank : reaim ? settlePaintedBefore.get(a)! : null;
		const paintedHost = owesPreviewEase ? settlePaintedHost.get(this) : undefined;
		if (owesPreviewEase) { settlePaintedHost.delete(this); settlePaintedBefore.delete(a); }
		const keep = (): void => { if (owesPreviewEase && paintedHost) settlePaintedBefore.set(a, paintedHost); };
		this.previewPaintedBlank = null;
		const legacyX = this.canvasMode && !paintedBefore && owesPreviewEase && cx !== rawX ? rawX - cx : 0;
		const legacyY = this.canvasMode && !paintedBefore && owesPreviewEase && cy !== rawY ? rawY - cy : 0;
		const legacyBounced = (legacyX !== 0 || legacyY !== 0) && this.startOverscrollBounce(a, legacyX, legacyY);
		if (cx === pan.x && cy === pan.y && !(paintedBefore && (!this.canvasMode || reaim))) {
			if (legacyBounced) this.writeViewportPan();
			else if (paperDriftMoved || this.previewPaperBoxDirty) this.writePaperPan();
			this.previewPaperBoxDirty = false;
			return;
		}
		if (liveFrame) writeLivePan(this, cx, cy, nativeLeft, nativeTop, effective);
		else { pan.x = cx; pan.y = cy; this.writeViewportPan(); }
		this.previewPaperBoxDirty = false;
		if (!paintedBefore) return;
		const hostLift = regular && paintedHost;
		const blank = reaim || hostLift ? settleHostBlank(this.view) : this.settleBlank(), live = reaim ? this.bounceOffset : null;
		const corrected = reaim ? (settleLineApplied.get(a) ?? 0) * this.cssScale : 0;
		const landed = reaim ? { x: blank.x - (live?.x ?? 0), y: blank.y - (live?.y ?? 0) + corrected } : blank;
		if (this.canvasMode) {
			const correctionX = paintedBefore.x - landed.x, correctionY = paintedBefore.y - landed.y;
			if (diagnosticsEnabled()) { const l = this.viewportLayout; scrollProbeExtent(`settle blank painted ${paintedBefore.x.toFixed(2)},${paintedBefore.y.toFixed(2)} landed ${landed.x.toFixed(2)},${landed.y.toFixed(2)} outer ${l ? l.externalScale.toFixed(4) : "-"} dpr ${this.winRef.devicePixelRatio} pane ${l ? `${l.paneWidth.toFixed(1)},${l.paneHeight.toFixed(1)}` : "-"}`); }
			if ((reaim || correctionX !== 0 || correctionY !== 0) && this.startOverscrollBounce(a, correctionX, correctionY, true, reaim)) { keep(); this.writeViewportPan(); }
			return;
		}
		const easeX = (hostLift ?? paintedBefore).x - landed.x;
		const easeY = (hostLift ?? paintedBefore).y - landed.y;
		if ((reaim || easeX !== 0 || easeY !== 0) && this.startOverscrollBounce(a, easeX, easeY, false, reaim)) { keep(); this.writeViewportPan(); }
	}

	function settleBlank(this: InkOverlayPlugin): { x: number; y: number } {
		const content = this.view.contentDOM.getBoundingClientRect(), scroller = this.view.scrollDOM.getBoundingClientRect();
		return { x: content.left - scroller.left, y: content.top - scroller.top };
	}

	function panAxisWindow(this: InkOverlayPlugin, size: number, span: number): { fits: boolean; min: number; max: number } {
		if (!(Number.isFinite(size) && Number.isFinite(span))) return { fits: false, min: -MAX_VIEWPORT_LAYOUT, max: MAX_VIEWPORT_LAYOUT };
		if (size > 0 && size <= span + PAN_FIT_SLACK_PX) return { fits: true, min: 0, max: Math.max(0, span - size) };
		const visible = Math.max(0, span - PAN_MIN_VISIBLE_PX);
		return { fits: false, min: size > 0 ? PAN_MIN_VISIBLE_PX - size : -visible, max: visible };
	}

	function dragGateReadout(this: InkOverlayPlugin): { dragFrame: boolean; neverZoomed: boolean; steady: boolean; next: number; fromScale: number; fromScaleValid: boolean;
		rawX: number; cx: number; rawY: number; cy: number; restCeilX: number; startX: number; startY: number; lastX: number; lastY: number;
		bounded: boolean; settling: boolean; floorX: number; floorY: number } {
		const b = this.boundReadout;
		return { dragFrame: b.dragFrame, neverZoomed: b.neverZoomed, steady: b.steady, next: b.next, fromScale: b.fromScale,
			fromScaleValid: b.fromScaleValid, rawX: b.rawX, cx: b.cx, rawY: b.rawY, cy: b.cy, restCeilX: b.restCeilX,
			startX: b.startX, startY: b.startY, lastX: b.lastX, lastY: b.lastY, bounded: b.bounded, settling: b.settling,
			floorX: b.floorX, floorY: b.floorY };
	}

	function panFitReadout(this: InkOverlayPlugin): { fitsX: boolean; fitsY: boolean; contentX: number; contentY: number; viewportX: number; viewportY: number; boundHits: number; boundMaxPx: number } {
		const layout = this.viewportLayout;
		const path = this.filePath(), extent = (path ? surfaceExtents.get(path) : null) ?? { x: 0, y: 0 };
		const effective = layout ? this.pinchScaleNow * layout.externalScale : this.pinchScaleNow;
		const contentX = this.pageContentWidth() * effective;
		const contentY = Math.max((this.view?.contentHeight ?? 0) / Math.min(1, this.view?.scaleY || 1), extent.y * this.fontZoom) * effective;
		const viewportX = layout ? layout.width * layout.externalScale - layout.gutterScreen : 0;
		const viewportY = layout ? layout.paneHeight * layout.externalScale : 0;
		return { fitsX: this.panAxisWindow(contentX, viewportX).fits, fitsY: this.panAxisWindow(contentY, viewportY).fits,
			contentX, contentY, viewportX, viewportY, boundHits: this.panBoundHits, boundMaxPx: this.panBoundMaxPx };
	}

	function reanchorPan(this: InkOverlayPlugin): void {
		const hold = this.panAnchorHold;
		if (!hold) return;
		if (!this.ownsPanSettle(hold)) { if (this.panAnchorHold === hold) this.retirePanSettle("ownership lost before the anchor pan"); return; }
		const sizer = this.panSizer();
		if (!sizer) return;
		const transform = sizer.style.transform;
		let local: number | null = null, top: number | null = null;
		try {
			sizer.style.removeProperty("transform");
			const host = this.view.dom.getBoundingClientRect();
			const column = contentOriginLeft(this.view.contentDOM);
			const content = this.view.contentDOM.getBoundingClientRect();
			this.previewHostOrigin = { left: host.left, top: host.top, valid: true };
			local = column === null ? null : (column - host.left) / hold.toScale;
			top = (content.top - host.top) / hold.toScale;
		} finally { sizer.style.transform = transform; }
		const ratio = hold.toScale / hold.fromScale;
		const zoomed = Number.isFinite(ratio) && (ratio < PAN_SETTLE_ZOOM_BAND.below || ratio > PAN_SETTLE_ZOOM_BAND.above);
		this.anchorPanTo(hold.toScale, hold, local, top, zoomed);
		hold.left = this.view.scrollDOM.scrollLeft; hold.top = this.view.scrollDOM.scrollTop;
	}

	function ownScrollRange(this: InkOverlayPlugin, range: SelectionRange, owner: object): SelectionRange | null {
		if (!Number.isSafeInteger(range.from) || !Number.isSafeInteger(range.to) || range.from < 0 || range.to > this.view.state.doc.length) return null;
		const wrappers = new WeakMap<SelectionRange, SelectionRange>();
		const wrap = (original: SelectionRange): SelectionRange => {
			const existing = wrappers.get(original);
			if (existing) return existing;
			const map = (...args: Parameters<SelectionRange["map"]>): SelectionRange =>
				wrap(original.map(...args));
			const wrapped = new Proxy(original, {
				get: (target, key, receiver): unknown => key === "map" ? map : Reflect.get(target, key, receiver),
			});
			wrappers.set(original, wrapped);
			this.scrollRangeOwners.set(wrapped, owner);
			return wrapped;
		};
		return wrap(range);
	}

	function overlayConsumeViewportScroll(this: InkOverlayPlugin, range: SelectionRange, request?: object): boolean {
		const owner = this.scrollRangeOwners.get(range);
		if (!owner) {
			this.retirePanSettle("a scroll request the overlay did not issue");
			if (scrollClaimText(this.view, range, request)) return true;
			delete this.inkOpening?.short;
			const r = this.router;
			if (!r || r.penOff()) return false;
			const now = performance.now();
			const kept = ownsNativeFallout({ activeStroke: r.activePenId !== null, now, ownershipTailUntil: r.ownershipTailUntil });
			if (diagnosticsEnabled() && !(request && rowedRequests.has(request))) {
				if (request) rowedRequests.add(request);
				try { foreignScrollRow(this, r, range, kept, now); } catch { /* empty */ }
			}
			return kept;
		}
		const hold = this.panAnchorHold;
		if (hold === owner) {
			if (!this.ownsPanSettle(hold) || this.view.scrollDOM.scrollLeft !== hold.left || this.view.scrollDOM.scrollTop !== hold.top) hold.outcome = "cancelled";
			else if (!hold.ready) { hold.outcome = "failed"; console.warn("Pinch settlement consumed before convergence"); }
			else hold.outcome = "converged";
			this.retirePanSettle("consumed");
		}
		return true;
	}

	function foreignScrollRow(overlay: InkOverlayPlugin, r: InlinePenRouter, range: SelectionRange, kept: boolean, now: number): void {
		const since = r.activePenId !== null ? "contact" : r.ownershipTailUntil > 0 ? `${Math.round(now - r.ownershipTailUntil + ROW_LIFT_TAIL_MS)} ms since lift` : "no lift";
		const s = overlay.view.scrollDOM;
		tr(SCROLL_FOREIGN_ROW, null, `${kept ? "kept" : "passed"}, ${since}: scrollTop ${+s.scrollTop.toFixed(1)} scrollLeft ${+s.scrollLeft.toFixed(1)}, range ${range.from}-${range.to} head ${range.head}`);
	}

	function ownsPanSettle(this: InkOverlayPlugin, hold: NonNullable<InkOverlayPlugin["panAnchorHold"]>): boolean {
		return this.panAnchorHold === hold && hold.generation === this.viewportGeneration &&
			hold.path === this.filePath() && hold.container === this.container && !!this.container &&
			!this.retiring && !this.frame.locked;
	}

	function clearViewportPan(this: InkOverlayPlugin): void {
		this.cancelOverscrollBounce();
		this.restorePinchLayers();
		this.previewPanEngaged = false;
		this.retirePanSettle("the pan was cleared");
		this.previewColumnLocal = null;
		if (this.previewHostOrigin) this.previewHostOrigin.valid = false;
		const pan = this.viewportPan;
		const had = !pan || pan.x !== 0 || pan.y !== 0;
		if (pan) { pan.x = 0; pan.y = 0; }
		if (had) this.writeViewportPan();
		if (this.panGuttersEl?.style && this.panGuttersWritten !== "") this.panGuttersEl.style.removeProperty("transform");
		this.panSizerEl = null;
		this.panGuttersEl = null;
		this.panGuttersMode = null;
		this.panGuttersWritten = "";
	}

 function columnMarginLocal(this: InkOverlayPlugin, layout:NonNullable<InkOverlayPlugin["viewportLayout"]>):number|null {
  const pad=layout.columnPad!==undefined&&layout.columnPad>0?layout.columnPad:0;
  const inner=layout.columnInner!==undefined&&layout.columnInner>0?layout.columnInner:0;
  return layout.columnLocal===null?null:layout.columnLocal-(layout.columnReserve>0?layout.columnReserve:0)-pad-inner;
 }

export function installPanSettle(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		panFloor,
		writeTextPan,
		writeViewportPan,
		observeAboveContent,
		anchorPanTo,
		settleBlank,
		panAxisWindow,
		dragGateReadout,
		panFitReadout,
		reanchorPan,
		ownScrollRange,
		consumeViewportScroll: overlayConsumeViewportScroll,
		ownsPanSettle,
		clearViewportPan,
		columnMarginLocal,
	});
}
