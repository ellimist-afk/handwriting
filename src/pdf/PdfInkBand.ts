import { buttonChanged, drawTags, linksChanged, pageLinks } from "./PdfInkLink";
import { CameraState } from "../camera/coordinates";
import { InkStroke, InkTool } from "../ink/Stroke";
import { WetInkRenderer } from "../ink/WetInkRenderer";
import { TailRenderer } from "../ink/TailRenderer";
import { drawStroke } from "../ink/StrokeRenderer";
import { livePages, PageBox } from "./PageMap";
import { bandBacking, bandFor, bandNeedsMove, PageBandBox, pageBandFor, scrollerSizeOf, viewportAt, wholePage } from "./PageBand";
import { installMethods } from "../inline/InstallMethods";
import { inkReadableOnScreenEnabled, isDarkTheme, isNeutralInkColor, withInkPage, withRawInk } from "../ink/InkTheme";
import { getInkColorHex } from "../ink/InkColor";
import { getInlineTool } from "../inline/InkOverlay";
import { pageDrawFinished, readCanvasDark, wholePageCanvasOf } from "./PdfViewerProbe";
import type { Attached, PenFrame, WetPair, PdfInkController } from "./PdfInkController";

declare module "./PdfInkController" {
	interface PdfInkController {
		sync(): void;
		syncForTool(): void;
		pageWidthPt(pageNumber: number, wPx: number, hPx: number, scale: number): number;
		isRotated(pageNumber: number): boolean;
		viewTurn(): ViewTurn | null;
		frameBox(pageNumber: number): PageBox | null;
		owns(pageNumber: number): boolean;
		ensureOverlay(pageNumber: number): void;
		pageElement(scroller: HTMLElement, pageNumber: number): HTMLElement | null;
		wetOn(pageNumber: number): WetPair | null;
		backingFor(pageEl: HTMLElement, box: PageBox): { pageW: number; pageH: number; band: PageBandBox; w: number; h: number; backing: number; } | null;
		bandBoxFor(page: { leftPx: number; topPx: number; widthPx: number; heightPx: number; }): PageBandBox | null;
		surfaceBacking(dpr: number): number;
		wetGestureLive(): boolean;
		syncBand(scroller: HTMLElement): boolean;
		attachPair(pageEl: HTMLElement, box: PageBox): WetPair | null;
		placeBanded(canvas: HTMLCanvasElement, band: PageBandBox, pageW: number, pageH: number): void;
		bandTransform(canvas: HTMLCanvasElement, band: PageBandBox, backing: number): void;
		detachPairFrom(pageNumber: number): void;
		dropPair(): void;
		restoreSelectionOutline(pageEl: HTMLElement, box: PageBox): void;
		refitPair(pageEl: HTMLElement, box: PageBox, size: { pageW: number; pageH: number; band: PageBandBox; w: number; h: number }): void;
		boxTurn(box: PageBox): ViewTurn;
		selectionFrame(pair: WetPair, box: PageBox): { cam: CameraState; matrix: TurnMatrix | null } | null;
		paint(pageEl: HTMLElement, box: PageBox, scale: number, zoomed: boolean): void;
		drawCommitted(ctx: CanvasRenderingContext2D, cam: CameraState, strokes: readonly InkStroke[], pageDark?: boolean): void;
		highlightLayered(pageNumber: number): boolean;
		highlightMultiplies(pageNumber: number): boolean;
		ensureHighlightLayer(pageEl: HTMLElement, attached: Attached): HighlightLayer;
		dropHighlightLayer(attached: Attached | undefined): boolean;
		pairHome(pageEl: HTMLElement, pageNumber: number): HTMLElement;
		seatPair(pageEl: HTMLElement, pageNumber: number): void;
		drawHighlights(ctx: CanvasRenderingContext2D, cam: CameraState, strokes: readonly InkStroke[]): void;
		putBackTaken(records: readonly MutationRecord[]): void;
		inkedPageShownBare(records: readonly MutationRecord[]): boolean;
		syncShownBare(): void;
	}
}

export const OVERLAY_CLASS = "handwriting-pdf-ink";

export interface HighlightLayer {
	group: HTMLElement;
	canvas: HTMLCanvasElement;
	painted: boolean;
	blend: "" | "normal";
}

export const HIGHLIGHT_GROUP_CLASS = "handwriting-pdf-highlight-group";
export const HIGHLIGHT_CANVAS_CLASS = "handwriting-pdf-highlight";

const highlightLayers = new WeakMap<Attached, HighlightLayer>();

function repaintOnRestore(controller: PdfInkController, canvas: HTMLCanvasElement): void {
	canvas.addEventListener("contextrestored", () => {
		for (const attached of controller.overlays.values()) {
			if (attached.canvas === canvas) attached.paintedCount = -1;
			const layer = highlightLayers.get(attached);
			if (layer?.canvas === canvas) layer.painted = false;
		}
		controller.schedule();
	});
}

type CanvasShade = "unread" | "dark" | "light" | "unseen-dark";
const canvasShades = new WeakMap<HTMLCanvasElement, CanvasShade>();

const divShades = new WeakMap<HTMLElement, boolean>();

const standIns = new WeakMap<HTMLCanvasElement, boolean>();

const atOnceSyncs = new WeakSet<PdfInkController>();

const pageCanvases = new WeakMap<PdfInkController, Map<number, HTMLCanvasElement>>();

const heldShades = new WeakMap<PdfInkController, { frame: PenFrame; page: number; dark: boolean }>();

const askedTools = new WeakMap<PdfInkController, string>();

function askedUnder(tool: InkTool, readable: boolean): string {
	return readable && tool === "pen" && isNeutralInkColor(getInkColorHex("pen")) ? "neutral-pen" : tool;
}

function keptDark(controller: PdfInkController, page: number): boolean {
	const canvas = pageCanvases.get(controller)?.get(page);
	if (canvas === undefined) return false;
	const shade = canvasShades.get(canvas);
	if (shade === "unread") return standIns.get(canvas) === true;
	return shade === "dark";
}

function gestureShade(controller: PdfInkController): { page: number; dark: boolean } | null {
	const frame = controller.frame;
	if (frame === null) return null;
	const held = heldShades.get(controller);
	if (held && held.frame === frame) return held;
	const page = controller.strokePageNumber;
	const fresh = { frame, page, dark: keptDark(controller, page) };
	heldShades.set(controller, fresh);
	return fresh;
}

function fileDarkPage(controller: PdfInkController, page: number): boolean {
	const held = gestureShade(controller);
	if (held && held.page === page) return held.dark;
	return keptDark(controller, page);
}

function pageShownDark(controller: PdfInkController, page: number): boolean {
	return appDarkPages(controller) || fileDarkPage(controller, page);
}

const switchShifts = (s: InkStroke): boolean => s.tool !== "highlighter" && isNeutralInkColor(s.color);

function shadePages(controller: PdfInkController, pages: ReadonlyArray<readonly [PageBox, HTMLElement | null]>): void {
	gestureShade(controller);
	const appDark = appDarkPages(controller);
	const reading = !appDark && controller.pageAssumption() !== "lighten";
	const readable = !appDark && inkReadableOnScreenEnabled();
	const atOnce = atOnceSyncs.has(controller);
	const contact = controller.frame !== null;
	const tool = getInlineTool();
	const highlighter = tool === "highlighter";
	const asking = askedUnder(tool, readable);
	const neutralPen = asking === "neutral-pen";
	const found = new Map<number, HTMLCanvasElement>();
	for (const [box, pageEl] of pages) {
		if (!pageEl) continue;
		const asked =
			(reading && (highlighter || controller.strokes(box.pageNumber).some((s) => s.tool === "highlighter"))) ||
			(readable && (neutralPen || controller.strokes(box.pageNumber).some(switchShifts)));
		if (!appDark && !asked) continue;
		const canvas = wholePageCanvasOf(pageEl);
		if (!canvas) continue;
		found.set(box.pageNumber, canvas);
		let shade = canvasShades.get(canvas);
		if (shade === undefined) {
			shade = appDark ? "unseen-dark" : "unread";
			canvasShades.set(canvas, shade);
		}
		if (shade !== "unread" || !asked) continue;
		const kept = divShades.get(pageEl);
		if (contact || !pageDrawFinished(pageEl) || (atOnce && kept !== undefined)) {
			if (kept !== undefined) standIns.set(canvas, kept);
			continue;
		}
		const read = readCanvasDark(canvas);
		const dark = read === true;
		canvasShades.set(canvas, dark ? "dark" : "light");
		if (read !== null || kept === undefined) divShades.set(pageEl, dark);
	}
	pageCanvases.set(controller, found);
	if (!contact) askedTools.set(controller, asking);
}

export function isHighlightLayerNode(node: Node): boolean {
	const list = (node as Partial<Element>).classList;
	return list !== undefined && (list.contains(HIGHLIGHT_GROUP_CLASS) || list.contains(HIGHLIGHT_CANVAS_CLASS));
}

export type ViewTurn = 0 | 90 | 180 | 270;

const turnSources = new WeakMap<PdfInkController, () => number | null>();

export function setViewTurnSource(controller: PdfInkController, source: () => number | null): void {
	turnSources.set(controller, source);
}

export function normalTurn(deg: number | null): ViewTurn | null {
	if (deg === null || !Number.isFinite(deg) || deg % 90 !== 0) return null;
	return (((deg % 360) + 360) % 360) as ViewTurn;
}

const paintedTurns = new WeakMap<object, ViewTurn>();

const paintedShades = new WeakMap<object, "dark" | "light">();

const boxTurns = new WeakMap<WetPair, ViewTurn>();

const pairPages = new WeakMap<WetPair, { w: number; h: number }>();

export type TurnMatrix = [number, number, number, number, number, number];

export function turnMatrix(turn: ViewTurn, pageW: number, pageH: number): TurnMatrix {
	switch (turn) {
		case 90:
			return [0, 1, -1, 0, pageW, 0];
		case 180:
			return [-1, 0, 0, -1, pageW, pageH];
		case 270:
			return [0, -1, 1, 0, 0, pageH];
		default:
			return [1, 0, 0, 1, 0, 0];
	}
}

function turnToPaint(turn: ViewTurn | null, known: { wPt: number; hPt: number } | undefined, wPx: number, hPx: number): ViewTurn {
	if (turn === null) return 0;
	if ((turn !== 90 && turn !== 270) || !known) return turn;
	const expected = (known.hPt - known.wPt) * (wPx + hPx) / (known.wPt + known.hPt);
	const observed = wPx - hPx;
	const disagrees = expected * observed < 0 && Math.abs(expected) > 1.5 && Math.abs(observed) > 1.5;
	return disagrees ? 0 : turn;
}

export const MAX_OVERLAY_PX = 10_000_000;


function sameBand(a: PageBandBox | null, b: PageBandBox): boolean {
	return a !== null && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}



	function sync(this: PdfInkController): void {
		if (!this.mounted) return;
		this.lastSyncAt = performance.now();
		const probed = this.probe();
		if (!probed) return;
		if (probed.scroller !== this.boundScroller) {
			if (this.frame !== null || this.builder !== null || this.erasing) this.penUp(undefined, true);
			this.dropOverlays();
			this.resetGestureState();
			this.bindTo(probed.scroller);
		}
		if (probed.scaleFactor === null) return;
		const scale = probed.scaleFactor;
		const boxes: PageBox[] = probed.pages.map((p) => ({
			pageNumber: p.pageNumber,
			leftPx: p.leftPx,
			topPx: p.topPx,
			widthPx: p.widthPx,
			heightPx: p.heightPx,
		}));
		const hasCanvas = new Set(probed.pages.filter((p) => p.hasCanvas).map((p) => p.pageNumber));
		const live = livePages(boxes, (n) => hasCanvas.has(n));
		const liveNumbers = new Set(live.map((b) => b.pageNumber));
		const pages = live.map((box) => [box, this.pageElement(probed.scroller, box.pageNumber)] as const);
		shadePages(this, pages);

		for (const [pageNumber, a] of [...this.overlays]) {
			if (!liveNumbers.has(pageNumber) && !this.owns(pageNumber)) {
				this.dropHighlightLayer(a);
				a.canvas.width = 0;
				a.canvas.height = 0;
				a.canvas.remove();
				this.detachPairFrom(pageNumber);
				this.overlays.delete(pageNumber);
			}
		}

		this.scrollerSize = scrollerSizeOf(probed.scroller);
		this.syncBand(probed.scroller);
		const zoomed = scale !== this.lastScale;
		this.lastScale = scale;
		for (const [box, pageEl] of pages) {
			if (!pageEl) continue;
			this.paint(pageEl, box, scale, zoomed);
		}
	}

	function syncForTool(this: PdfInkController): void {
		if (!this.mounted || this.frame !== null) return;
		const readable = inkReadableOnScreenEnabled() && !appDarkPages(this);
		if (askedTools.get(this) === askedUnder(getInlineTool(), readable)) return;
		this.sync();
	}

	function pageWidthPt(this: PdfInkController, pageNumber: number, wPx: number, hPx: number, scale: number): number {
		const turn = this.viewTurn();
		if (turn === 90 || turn === 270) [wPx, hPx] = [hPx, wPx];
		const known = this.pageSize.get(pageNumber);
		if (known) {
			if (!Number.isFinite(wPx) || !Number.isFinite(hPx) || wPx <= 0 || hPx <= 0) return known.wPt;
			const expected = (known.wPt - known.hPt) * (wPx + hPx) / (known.wPt + known.hPt);
			const observed = wPx - hPx;
			const flipped = expected * observed < 0 && Math.abs(expected) > 1.5 && Math.abs(observed) > 1.5;
			if (flipped || (turn !== null && turn !== 0)) this.rotated.add(pageNumber);
			else {
				this.rotated.delete(pageNumber);
				this.warnedRotated.delete(pageNumber);
			}
			return known.wPt;
		}
		if (!Number.isFinite(scale) || scale <= 0 || wPx <= 0 || hPx <= 0) return 0;
		const size = { wPt: wPx / scale, hPt: hPx / scale };
		this.pageSize.set(pageNumber, size);
		if (turn !== null && turn !== 0) this.rotated.add(pageNumber);
		return size.wPt;
	}

	function isRotated(this: PdfInkController, pageNumber: number): boolean {
		return this.rotated.has(pageNumber);
	}

	function viewTurn(this: PdfInkController): ViewTurn | null {
		const source = turnSources.get(this);
		if (!source) return null;
		try {
			return normalTurn(source());
		} catch {
			return null;
		}
	}

	function frameBox(this: PdfInkController, pageNumber: number): PageBox | null {
		const probed = this.probe();
		const p = probed?.pages.find((x) => x.pageNumber === pageNumber);
		return p
			? {
					pageNumber: p.pageNumber,
					leftPx: p.leftPx,
					topPx: p.topPx,
					widthPx: p.widthPx,
					heightPx: p.heightPx,
				}
			: null;
	}

	function owns(this: PdfInkController, pageNumber: number): boolean {
		return pageNumber === this.strokePageNumber && !this.idle;
	}

	function ensureOverlay(this: PdfInkController, pageNumber: number): void {
		const probed = this.probe();
		if (!probed) return;
		const pageEl = this.pageElement(probed.scroller, pageNumber);
		const box = probed.pages.find((p) => p.pageNumber === pageNumber);
		if (!pageEl || !box || probed.scaleFactor === null) return;
		this.paint(
			pageEl,
			{
				pageNumber: box.pageNumber,
				leftPx: box.leftPx,
				topPx: box.topPx,
				widthPx: box.widthPx,
				heightPx: box.heightPx,
			},
			probed.scaleFactor,
			false
		);
	}

	function pageElement(this: PdfInkController, scroller: HTMLElement, pageNumber: number): HTMLElement | null {
		return scroller.querySelector(`div.page[data-page-number="${pageNumber}"]`);
	}

	function wetOn(this: PdfInkController, pageNumber: number): WetPair | null {
		return this.pair !== null && this.wetHostPage === pageNumber ? this.pair : null;
	}

	function backingFor(this: PdfInkController,
		pageEl: HTMLElement,
		box: PageBox
	): {
		pageW: number;
		pageH: number;
		band: PageBandBox;
		w: number;
		h: number;
		backing: number;
	} | null {
		const pageW = pageEl.clientWidth;
		const pageH = pageEl.clientHeight;
		if (pageW <= 0 || pageH <= 0) return null;
		const band = this.bandBoxFor({
			leftPx: box.leftPx,
			topPx: box.topPx,
			widthPx: pageW,
			heightPx: pageH,
		});
		if (!band) return null;
		const dpr = this.win.devicePixelRatio || 1;
		const surface = this.surfaceBacking(dpr);
		const backing = surface > 0 ? surface : bandBacking(band.width, band.height, dpr, MAX_OVERLAY_PX);
		return {
			pageW,
			pageH,
			band,
			w: Math.max(1, Math.round(band.width * backing)),
			h: Math.max(1, Math.round(band.height * backing)),
			backing,
		};
	}

	function bandBoxFor(this: PdfInkController, page: {
		leftPx: number;
		topPx: number;
		widthPx: number;
		heightPx: number;
	}): PageBandBox | null {
		const band = this.band;
		if (!band) return wholePage(page);
		if (band.width <= 0 || band.height <= 0) return null;
		return pageBandFor(band, page);
	}

	function surfaceBacking(this: PdfInkController, dpr: number): number {
		const band = this.band;
		if (!band || band.width <= 0 || band.height <= 0) return 0;
		if (this.bandBackingPx > 0 && this.bandBackingDpr === dpr) return this.bandBackingPx;
		this.bandBackingPx = bandBacking(band.width, band.height, dpr, MAX_OVERLAY_PX);
		this.bandBackingDpr = dpr;
		return this.bandBackingPx;
	}

	function wetGestureLive(this: PdfInkController): boolean {
		return !this.idle;
	}

	function syncBand(this: PdfInkController, scroller: HTMLElement): boolean {
		if (this.wetGestureLive()) return false;
		const size = this.scrollerSize ?? (this.scrollerSize = scrollerSizeOf(scroller));
		const viewport = viewportAt(size, scroller.scrollLeft, scroller.scrollTop);
		if (!bandNeedsMove(this.band, viewport)) return false;
		this.band = bandFor(viewport);
		this.bandBackingPx = 0;
		return true;
	}

	function attachPair(this: PdfInkController, pageEl: HTMLElement, box: PageBox): WetPair | null {
		const pageNumber = box.pageNumber;
		const size = this.backingFor(pageEl, box);
		if (!size) return this.pair;
		let pair = this.pair;
		if (!pair) {
			const wetCanvas = pageEl.createEl("canvas", { cls: OVERLAY_CLASS });
			wetCanvas.setAttribute("aria-hidden", "true");
			const headCanvas = pageEl.createEl("canvas", { cls: OVERLAY_CLASS });
			headCanvas.setAttribute("aria-hidden", "true");
			const wet = new WetInkRenderer(wetCanvas, false);
			wet.asSaved = true;
			wet.pageDark = () => (inkReadableOnScreenEnabled() ? pageShownDark(this, this.strokePageNumber) : null);
			const tail = new TailRenderer(headCanvas);
			wet.smooth = true;
			wet.shape = true;
			pair = { wetCanvas, headCanvas, wet, tail };
			this.pair = pair;
		} else {
			this.seatPair(pageEl, pageNumber);
		}
		if (pair.wetCanvas.width !== size.w || pair.wetCanvas.height !== size.h) {
			pair.wetCanvas.width = size.w;
			pair.wetCanvas.height = size.h;
			pair.headCanvas.width = size.w;
			pair.headCanvas.height = size.h;
			pair.wet.applyDpr(size.backing);
			pair.tail.applyDpr(size.backing);
		}
		this.placeBanded(pair.wetCanvas, size.band, size.pageW, size.pageH);
		this.placeBanded(pair.headCanvas, size.band, size.pageW, size.pageH);
		this.bandTransform(pair.wetCanvas, size.band, size.backing);
		this.bandTransform(pair.headCanvas, size.band, size.backing);
		if (this.wetHostPage !== pageNumber || !sameBand(this.pairBand, size.band)) {
			pair.wet.clear(size.pageW, size.pageH);
			pair.tail.clearAll(size.pageW, size.pageH);
		}
		this.wetHostPage = pageNumber;
		this.pairBand = size.band;
		pairPages.set(pair, { w: size.pageW, h: size.pageH });
		return pair;
	}

	function placeBanded(this: PdfInkController, canvas: HTMLCanvasElement, band: PageBandBox, pageW: number, pageH: number): void {
		const pct = (v: number, of: number): string => `${of > 0 ? (v / of) * 100 : 0}%`;
		canvas.setCssStyles({
			left: pct(band.left, pageW),
			top: pct(band.top, pageH),
			right: "auto",
			bottom: "auto",
			width: pct(band.width, pageW),
			height: pct(band.height, pageH),
		});
	}

	function bandTransform(this: PdfInkController, canvas: HTMLCanvasElement, band: PageBandBox, backing: number): void {
		const ctx = canvas.getContext("2d");
		if (!ctx) return;
		ctx.setTransform(backing, 0, 0, backing, -band.left * backing, -band.top * backing);
	}

	function detachPairFrom(this: PdfInkController, pageNumber: number): void {
		if (this.wetHostPage !== pageNumber) return;
		this.pair?.wetCanvas.remove();
		this.pair?.headCanvas.remove();
		this.wetHostPage = 0;
		this.pairBand = null;
	}

	function dropPair(this: PdfInkController): void {
		this.pair?.wetCanvas.remove();
		this.pair?.headCanvas.remove();
		this.pair = null;
		this.wetHostPage = 0;
		this.pairBand = null;
	}

	function restoreSelectionOutline(this: PdfInkController, pageEl: HTMLElement, box: PageBox): void {
		if (this.selected.length === 0 || this.selectionPage !== box.pageNumber) return;
		if (this.wetHostPage === box.pageNumber || this.wetGestureLive()) return;
		this.attachPair(pageEl, box);
		this.drawLasso(box);
	}

	function refitPair(this: PdfInkController, pageEl: HTMLElement, box: PageBox, size: { pageW: number; pageH: number; band: PageBandBox; w: number; h: number }): void {
		const pair = this.pair;
		if (!pair || this.wetHostPage !== box.pageNumber || this.wetGestureLive()) return;
		const held = this.selected.length > 0 && this.selectionPage === box.pageNumber;
		const placed = pairPages.get(pair);
		const fits =
			pair.wetCanvas.width === size.w &&
			pair.wetCanvas.height === size.h &&
			sameBand(this.pairBand, size.band) &&
			placed?.w === size.pageW &&
			placed?.h === size.pageH;
		if (fits && !(held && ((boxTurns.get(pair) ?? 0) !== this.boxTurn(box) || buttonChanged(this, box.pageNumber)))) return;
		if (held) {
			this.attachPair(pageEl, box);
			this.drawLasso(box);
			return;
		}
		const seated = pair.wetCanvas.parentNode !== null || pair.headCanvas.parentNode !== null;
		this.detachPairFrom(box.pageNumber);
		if (seated) markOwnMove(this, pair.wetCanvas, pair.headCanvas);
	}

	function boxTurn(this: PdfInkController, box: PageBox): ViewTurn {
		return turnToPaint(this.viewTurn(), this.pageSize.get(box.pageNumber), box.widthPx, box.heightPx);
	}

	function selectionFrame(this: PdfInkController, pair: WetPair, box: PageBox): { cam: CameraState; matrix: TurnMatrix | null } | null {
		const turn = this.boxTurn(box);
		if (turn === 0) {
			boxTurns.delete(pair);
			const cam = this.cameraFor(box);
			return cam ? { cam, matrix: null } : null;
		}
		const wPt = this.pageSize.get(box.pageNumber)?.wPt ?? 0;
		if (wPt <= 0) return null;
		boxTurns.set(pair, turn);
		const uprightW = turn === 90 || turn === 270 ? box.heightPx : box.widthPx;
		return {
			cam: { x: 0, y: 0, zoom: uprightW / wPt },
			matrix: turnMatrix(turn, box.widthPx, box.heightPx),
		};
	}

	function paint(this: PdfInkController, pageEl: HTMLElement, box: PageBox, scale: number, zoomed: boolean): void {
		const strokes = this.strokes(box.pageNumber);
		let attached = this.overlays.get(box.pageNumber);
		if (strokes.length === 0 && !this.owns(box.pageNumber)) {
			if (attached) {
				this.dropHighlightLayer(attached);
				attached.canvas.remove();
				this.detachPairFrom(box.pageNumber);
				this.overlays.delete(box.pageNumber);
			}
			return;
		}
		if (this.win.getComputedStyle(pageEl).position === "static") {
			pageEl.setCssStyles({ position: "relative" });
		}
		if (attached && attached.canvas.parentElement !== pageEl) {
			this.dropHighlightLayer(attached);
			attached.canvas.remove();
			if (!this.owns(box.pageNumber)) this.detachPairFrom(box.pageNumber);
			this.overlays.delete(box.pageNumber);
			attached = undefined;
		}
		const size = this.backingFor(pageEl, box);
		if (!size) {
			if (attached && !this.owns(box.pageNumber)) {
				this.dropHighlightLayer(attached);
				attached.canvas.width = 0;
				attached.canvas.height = 0;
				attached.canvas.remove();
				this.detachPairFrom(box.pageNumber);
				this.overlays.delete(box.pageNumber);
			}
			return;
		}
		const rebuilt = !attached;
		if (!attached) {
			const canvas = pageEl.createEl("canvas", { cls: OVERLAY_CLASS });
			canvas.setAttribute("aria-hidden", "true");
			repaintOnRestore(this, canvas);
			attached = { canvas, paintedScale: 0, paintedCount: -1, paintedBand: null };
			this.overlays.set(box.pageNumber, attached);
		}
		const hadLayer = highlightLayers.has(attached);
		const wantLayer =
			(strokes.some((s) => s.tool === "highlighter") || (this.wetHighlighter && this.wetHostPage === box.pageNumber)) &&
			this.highlightLayered(box.pageNumber);
		const layer = wantLayer ? this.ensureHighlightLayer(pageEl, attached) : null;
		if (layer) blendGroup(layer, this.highlightMultiplies(box.pageNumber));
		const dropped = !wantLayer && this.dropHighlightLayer(attached);
		if (dropped) attached.paintedCount = -1;
		if (this.wetHostPage === box.pageNumber && this.pair && (rebuilt || (layer !== null && !hadLayer))) {
			this.seatPair(pageEl, box.pageNumber);
		}
		this.refitPair(pageEl, box, size);
		const links = pageLinks(this);
		const reported = this.viewTurn() ?? 0;
		const turn = turnToPaint(reported, this.pageSize.get(box.pageNumber), size.pageW, size.pageH);
		const shade =
			inkReadableOnScreenEnabled() && strokes.some(switchShifts) ? (pageShownDark(this, box.pageNumber) ? "dark" : "light") : undefined;
		if (
			!zoomed &&
			attached.paintedScale === scale &&
			attached.paintedCount === strokes.length &&
			!linksChanged(attached, links) &&
			sameBand(attached.paintedBand, size.band) &&
			(paintedTurns.get(attached) ?? 0) === reported &&
			paintedShades.get(attached) === shade &&
			!dropped &&
			(layer === null || layer.painted)
		) {
			return;
		}

		const { pageW, pageH, band, w, h, backing } = size;
		const canvas = attached.canvas;
		if (canvas.width !== w || canvas.height !== h) {
			canvas.width = w;
			canvas.height = h;
		}
		this.placeBanded(canvas, band, pageW, pageH);
		const ctx = canvas.getContext("2d");
		if (!ctx) return;
		ctx.setTransform(backing, 0, 0, backing, -band.left * backing, -band.top * backing);
		ctx.clearRect(0, 0, pageW, pageH);
		const pageWidthPt = this.pageWidthPt(box.pageNumber, pageW, pageH, scale);
		if (pageWidthPt <= 0) return;
		const uprightW = turn === 90 || turn === 270 ? pageH : pageW;
		if (turn !== 0) ctx.transform(...turnMatrix(turn, pageW, pageH));
		const cam = { x: 0, y: 0, zoom: uprightW / pageWidthPt };
		if (layer) {
			const hc = layer.canvas;
			if (hc.width !== w || hc.height !== h) {
				hc.width = w;
				hc.height = h;
			}
			this.placeBanded(hc, band, pageW, pageH);
			const hctx = hc.getContext("2d");
			if (hctx) {
				hctx.setTransform(backing, 0, 0, backing, -band.left * backing, -band.top * backing);
				hctx.clearRect(0, 0, pageW, pageH);
				if (turn !== 0) hctx.transform(...turnMatrix(turn, pageW, pageH));
				this.drawHighlights(hctx, cam, strokes);
			}
			layer.painted = true;
			this.drawCommitted(ctx, cam, hctx ? strokes.filter((s) => s.tool !== "highlighter") : strokes, shade === undefined ? undefined : shade === "dark");
		} else {
			this.drawCommitted(ctx, cam, strokes, shade === undefined ? undefined : shade === "dark");
		}
		drawTags(this, attached, ctx, cam, box.pageNumber, strokes, links, turnMatrix(turn, pageW, pageH));
		if (reported !== 0) paintedTurns.set(attached, reported);
		else paintedTurns.delete(attached);
		if (shade !== undefined) paintedShades.set(attached, shade);
		else paintedShades.delete(attached);
		attached.paintedScale = scale;
		attached.paintedCount = strokes.length;
		attached.paintedBand = band;
		if (rebuilt) this.restoreSelectionOutline(pageEl, box);
	}

	function drawCommitted(this: PdfInkController, ctx: CanvasRenderingContext2D, cam: CameraState, strokes: readonly InkStroke[], pageDark?: boolean): void {
		const draw = () => {
			ctx.globalAlpha = 0.35;
			for (const s of strokes) if (s.tool === "highlighter") drawStroke(ctx, cam, s, undefined, true);
			ctx.globalAlpha = 1;
			for (const s of strokes) if (s.tool !== "highlighter") drawStroke(ctx, cam, s, undefined, true);
		};
		if (pageDark === undefined) withRawInk(draw);
		else withInkPage(pageDark, draw);
	}

	function drawHighlights(this: PdfInkController, ctx: CanvasRenderingContext2D, cam: CameraState, strokes: readonly InkStroke[]): void {
		ctx.globalAlpha = 1;
		withRawInk(() => {
			for (const s of strokes) if (s.tool === "highlighter") drawStroke(ctx, cam, s, undefined, true);
		});
	}

	function highlightLayered(this: PdfInkController, _pageNumber: number): boolean {
		return true;
	}

	function highlightMultiplies(this: PdfInkController, pageNumber: number): boolean {
		return this.pageAssumption() !== "lighten" && !appDarkPages(this) && !fileDarkPage(this, pageNumber);
	}

	function blendGroup(layer: HighlightLayer, multiplies: boolean): void {
		const want = multiplies ? "" : "normal";
		if (layer.blend === want) return;
		layer.group.setCssStyles({ mixBlendMode: want });
		layer.blend = want;
	}

	function appDarkPages(controller: PdfInkController): boolean {
		const scroller = controller.boundScroller;
		if (typeof scroller?.closest !== "function") return false;
		const container = scroller.closest(".pdf-container");
		const doc = container?.ownerDocument;
		if (!container || !doc) return false;
		const themed = container.classList.contains("mod-themed");
		const dark = isDarkTheme(doc);
		return themed && dark;
	}

	function ensureHighlightLayer(this: PdfInkController, pageEl: HTMLElement, attached: Attached): HighlightLayer {
		const had = highlightLayers.get(attached);
		if (had && had.group.parentElement === pageEl) {
			if (had.group.nextElementSibling !== attached.canvas && attached.canvas.parentElement === pageEl) {
				pageEl.insertBefore(had.group, attached.canvas);
			}
			return had;
		}
		if (had) this.dropHighlightLayer(attached);
		const group = pageEl.createDiv({ cls: `${OVERLAY_CLASS} ${HIGHLIGHT_GROUP_CLASS}` });
		group.setAttribute("aria-hidden", "true");
		if (attached.canvas.parentElement === pageEl) pageEl.insertBefore(group, attached.canvas);
		const canvas = group.createEl("canvas", { cls: `${OVERLAY_CLASS} ${HIGHLIGHT_CANVAS_CLASS}` });
		repaintOnRestore(this, canvas);
		canvas.setAttribute("aria-hidden", "true");
		const layer: HighlightLayer = { group, canvas, painted: false, blend: "" };
		highlightLayers.set(attached, layer);
		return layer;
	}

	function dropHighlightLayer(this: PdfInkController, attached: Attached | undefined): boolean {
		const layer = attached ? highlightLayers.get(attached) : undefined;
		if (!attached || !layer) return false;
		const pair = this.pair;
		const page = layer.group.parentElement;
		if (pair && pair.wetCanvas.parentElement === layer.group && page) {
			page.appendChild(pair.wetCanvas);
			page.appendChild(pair.headCanvas);
			markOwnMove(this, pair.wetCanvas, pair.headCanvas);
		}
		layer.canvas.width = 0;
		layer.canvas.height = 0;
		layer.group.remove();
		highlightLayers.delete(attached);
		return true;
	}

	function pairHome(this: PdfInkController, pageEl: HTMLElement, pageNumber: number): HTMLElement {
		if (!this.wetHighlighter || !this.highlightLayered(pageNumber)) return pageEl;
		const attached = this.overlays.get(pageNumber);
		if (!attached || attached.canvas.parentElement !== pageEl) return pageEl;
		const layer = this.ensureHighlightLayer(pageEl, attached);
		blendGroup(layer, this.highlightMultiplies(pageNumber));
		return layer.group;
	}

	function seatPair(this: PdfInkController, pageEl: HTMLElement, pageNumber: number): void {
		const pair = this.pair;
		if (!pair) return;
		const home = this.pairHome(pageEl, pageNumber);
		if (pair.wetCanvas.parentElement === home && home.lastElementChild === pair.headCanvas) return;
		const from = pair.wetCanvas.parentElement;
		const groupMove =
			(home !== pageEl && (from === pageEl || from === home)) ||
			(home === pageEl && from !== null && from.parentElement === pageEl && isHighlightLayerNode(from));
		home.appendChild(pair.wetCanvas);
		home.appendChild(pair.headCanvas);
		if (groupMove) markOwnMove(this, pair.wetCanvas, pair.headCanvas);
	}

	function putBackTaken(this: PdfInkController, records: readonly MutationRecord[]): void {
		if (!this.mounted) return;
		let held: Map<Node, number> | null = null;
		const taken = new Map<number, Element>();
		for (const record of records) {
			if (record.type !== "childList" || record.target.nodeType !== 1) continue;
			for (const node of Array.from(record.removedNodes)) {
				if (node.parentNode !== null || !isOwnNode(node)) continue;
				held ??= heldNodes(this);
				const pageNumber = held.get(node);
				if (pageNumber !== undefined && !taken.has(pageNumber)) taken.set(pageNumber, record.target as Element);
			}
		}
		for (const [pageNumber, pageEl] of taken) {
			if (!pageEl.isConnected || pageEl.getAttribute("data-page-number") !== String(pageNumber)) continue;
			if (pageEl.querySelector(`canvas:not(.${OVERLAY_CLASS})`) === null) continue;
			const pair = this.pair;
			const pairHere = pair !== null && pair.wetCanvas.parentElement === pageEl ? pair.wetCanvas : null;
			const attached = this.overlays.get(pageNumber);
			if (attached) {
				if (attached.canvas.parentNode === null) pageEl.insertBefore(attached.canvas, pairHere);
				const layer = highlightLayers.get(attached);
				if (layer && layer.group.parentNode === null) {
					pageEl.insertBefore(layer.group, attached.canvas.parentElement === pageEl ? attached.canvas : pairHere);
				}
			}
			if (pair && this.wetHostPage === pageNumber && pair.wetCanvas.parentNode === null) {
				this.seatPair(pageEl as HTMLElement, pageNumber);
			}
		}
	}

	function inkedPageShownBare(this: PdfInkController, records: readonly MutationRecord[]): boolean {
		if (!this.mounted) return false;
		for (const record of records) {
			if (record.type !== "childList" || record.target.nodeType !== 1 || record.addedNodes.length === 0) continue;
			if (!Array.from(record.addedNodes).some(holdsViewerCanvas)) continue;
			const pageEl = (record.target as Element).closest("div.page[data-page-number]");
			if (!pageEl) continue;
			const pageNumber = Number(pageEl.getAttribute("data-page-number"));
			if (this.strokes(pageNumber).length === 0) continue;
			if (this.overlays.get(pageNumber)?.canvas.parentElement === pageEl) continue;
			return true;
		}
		return false;
	}

	function syncShownBare(this: PdfInkController): void {
		atOnceSyncs.add(this);
		try {
			this.sync();
		} finally {
			atOnceSyncs.delete(this);
		}
	}

function isOwnNode(node: Node): boolean {
	return (node as Partial<Element>).classList?.contains(OVERLAY_CLASS) === true;
}

function holdsViewerCanvas(node: Node): boolean {
	if (node.nodeType !== 1) return false;
	const el = node as Element;
	if (el.tagName === "CANVAS") return !el.classList.contains(OVERLAY_CLASS);
	return el.querySelector(`canvas:not(.${OVERLAY_CLASS})`) !== null;
}

function heldNodes(controller: PdfInkController): Map<Node, number> {
	const held = new Map<Node, number>();
	for (const [pageNumber, attached] of controller.overlays) {
		held.set(attached.canvas, pageNumber);
		const layer = highlightLayers.get(attached);
		if (layer) held.set(layer.group, pageNumber);
	}
	const pair = controller.pair;
	if (pair && controller.wetHostPage > 0) {
		held.set(pair.wetCanvas, controller.wetHostPage);
		held.set(pair.headCanvas, controller.wetHostPage);
	}
	return held;
}

const ownMoves = new WeakMap<PdfInkController, Map<Node, number>>();

function markOwnMove(controller: PdfInkController, ...nodes: Node[]): void {
	let marked = ownMoves.get(controller);
	if (!marked) {
		marked = new Map();
		ownMoves.set(controller, marked);
	}
	const held = marked;
	for (const n of nodes) held.set(n, (held.get(n) ?? 0) + 1);
	queueMicrotask(() => {
		for (const n of nodes) {
			const left = (held.get(n) ?? 0) - 1;
			if (left > 0) held.set(n, left);
			else held.delete(n);
		}
	});
}

export function isOwnLayerRecord(controller: PdfInkController, record: MutationRecord): boolean {
	if (record.type !== "childList") return false;
	const nodes = [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)];
	if (nodes.length === 0) return false;
	const marked = ownMoves.get(controller);
	return nodes.every((n) => isHighlightLayerNode(n) || (marked?.get(n) ?? 0) > 0);
}

export function installPdfBand(proto: PdfInkController): void {
	installMethods(proto, {
		sync,
		syncForTool,
		pageWidthPt,
		isRotated,
		viewTurn,
		frameBox,
		owns,
		ensureOverlay,
		pageElement,
		wetOn,
		backingFor,
		bandBoxFor,
		surfaceBacking,
		wetGestureLive,
		syncBand,
		attachPair,
		placeBanded,
		bandTransform,
		detachPairFrom,
		dropPair,
		restoreSelectionOutline,
		refitPair,
		boxTurn,
		selectionFrame,
		paint,
		drawCommitted,
		highlightLayered,
		highlightMultiplies,
		ensureHighlightLayer,
		dropHighlightLayer,
		pairHome,
		seatPair,
		drawHighlights,
		putBackTaken,
		inkedPageShownBare,
		syncShownBare,
	});
}
