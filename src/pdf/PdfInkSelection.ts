import { drawLinkButton } from "./PdfInkLink";
import { padBBox, pointInBBox, polygonBounds, scaleStroke, strokeInLasso, unionBounds } from "../objects/Selection";
import { copyInk, inkClipboardMarker, inkCopiedFrom, keepCutOnDevice, pasteInk } from "../inline/InkClipboard";
import { withInkDestination } from "../ink/InkTheme";
import { pdfPageDestination } from "../ink/InkPdf";
import { HIGHLIGHTER_ALPHA } from "../ink/PenStyle";
import { PenSample } from "../input/PointerRouter";
import { clipboardSize } from "../inline/InkClipboard";
import type { InkStroke } from "../ink/Stroke";
import { drawnBox } from "../ink/StrokeOutline";
import { runDetached } from "../util/Detached";
import { dragRoom, PageBox, snipViewport, stepInRoom } from "./PageMap";
import { wholePageCanvasOf } from "./PdfViewerProbe";
import { installMethods } from "../inline/InstallMethods";
import type { SnipResult, PdfInkController } from "./PdfInkController";
import type { HandwritingPlugin } from "../main";
import { tl } from "../i18n/tl";

declare module "./PdfInkController" {
	interface PdfInkController {
		selectionGrabbed(pageNumber: number, p: { x: number; y: number }, scale: number): boolean;
		lassoDown(box: PageBox, scale: number, sample: PenSample, scroller: HTMLElement): void;
		queueEditFrame(box: PageBox, kind: "lasso" | "space", path?: string, page?: number, strokeIds?: string[], dx?: number, dy?: number): void;
		flushEditFrame(paint?: boolean): void;
		lassoMove(box: PageBox, scale: number, sample: PenSample, scroller: HTMLElement): void;
		snipSelection(): Promise<SnipResult>;
		selectionBounds(page: number): ReturnType<typeof unionBounds>;
		clearSelection(): void;
		dissolveSelection(): void;
		drawLasso(box: PageBox): void;
		deleteSelection(): boolean;
		lassoUp(page: number): void;
		copyToClipboard(): number;
		copySelection(): void;
		deleteSelectionCommand(): boolean;
		cutSelectionCommand(): void;
		notifyUnidentified(): void;
		cutSelection(): number;
		pasteFromClipboard(): void;
	}
}

const MAX_SNIP_PX = 4_000_000;

const SELECTION_GRAB_PAD_PX = 8;


	function selectionGrabbed(this: PdfInkController, pageNumber: number, p: { x: number; y: number }, scale: number): boolean {
		const bounds = this.selectionBounds(pageNumber);
		return !!bounds && pointInBBox(p.x, p.y, padBBox(bounds, SELECTION_GRAB_PAD_PX / scale));
	}

	function lassoDown(this: PdfInkController, box: PageBox, scale: number, sample: PenSample, scroller: HTMLElement): void {
		const p = this.pagePoint(box, scale, sample, scroller);
		if (!p) return;
		this.showLassoCursor(sample);
		if (this.selectionGrabbed(box.pageNumber, p, scale)) {
			this.dragFrom = { x: p.x, y: p.y };
			this.dragTotal = { dx: 0, dy: 0 };
			return;
		}
		this.clearSelection();
		this.lassoPts = [{ x: p.x, y: p.y }];
		this.sayIfPageEmpty(box.pageNumber, "select");
	}

	function queueEditFrame(this: PdfInkController, box: PageBox, kind: "lasso" | "space", path?: string, page?: number, strokeIds?: string[], dx = 0, dy = 0): void {
		if (path && page !== undefined && strokeIds) {
			this.editTarget ??= { path, page, strokeIds: [...strokeIds] };
			this.editDelta.dx += dx;
			this.editDelta.dy += dy;
		}
		this.editPaint = { box, kind };
		if (this.editFrame !== null) return;
		const frame = this.frame;
		this.editFrame = this.win.requestAnimationFrame(() => {
			if (this.frame !== frame) return;
			this.flushEditFrame();
		});
	}

	function flushEditFrame(this: PdfInkController, paint = true): void {
		if (this.editFrame !== null) this.win.cancelAnimationFrame(this.editFrame);
		this.editFrame = null;
		const target = this.editTarget;
		const { dx, dy } = this.editDelta;
		this.editDelta = { dx: 0, dy: 0 };
		const pendingPaint = this.editPaint;
		this.editPaint = null;
		if (target && target.path === this.documentId() && (dx !== 0 || dy !== 0)) {
			this.apply({ type: "move", path: target.path, strokeIds: target.strokeIds, dx, dy }, target.page, "live");
		}
		if (!paint || !pendingPaint) return;
		if (pendingPaint.kind === "space") this.drawSpaceLine(pendingPaint.box);
		else if (this.lassoPts.length > 0 || this.dragFrom) this.drawLasso(pendingPaint.box);
	}

	function lassoMove(this: PdfInkController, box: PageBox, scale: number, sample: PenSample, scroller: HTMLElement): void {
		const p = this.pagePoint(box, scale, sample, scroller);
		if (!p) return;
		if (this.dragFrom) {
			if (this.selected.length === 0) return;
			const room = dragRoom(this.dragTotal, box, scale, () => {
				const picked = new Set(this.selected);
				return this.strokes(this.selectionPage).filter((s) => picked.has(s.id)).map(drawnBox);
			});
			const penX = p.x - this.dragFrom.x, penY = p.y - this.dragFrom.y;
			const dx = stepInRoom(this.dragTotal.dx, penX, room.minX, room.maxX);
			const dy = stepInRoom(this.dragTotal.dy, penY, room.minY, room.maxY);
			this.dragFrom = { x: dx === penX ? p.x : this.dragFrom.x + dx, y: dy === penY ? p.y : this.dragFrom.y + dy };
			this.dragTotal.dx += dx;
			this.dragTotal.dy += dy;
			const id = this.documentId();
			if (id && (dx !== 0 || dy !== 0)) {
				this.queueEditFrame(box, "lasso", id, this.selectionPage, this.selected, dx, dy);
			}
			return;
		}
		this.lassoPts.push({ x: p.x, y: p.y });
		this.queueEditFrame(box, "lasso");
	}

	async function snipSelection(this: PdfInkController): Promise<SnipResult> {
		const page = this.selectionPage;
		const b = this.selectionBounds(page);
		if (!b) return { ok: false, reason: tl("nothing is selected to snip") };
		const probed = this.probe();
		if (!probed || probed.scaleFactor === null) {
			return { ok: false, reason: tl("the PDF viewer could not be read") };
		}
		const pageEl = this.pageElement(probed.scroller, page);
		if (!pageEl) return { ok: false, reason: tl("page {page} is not in the viewer", { page }) };
		const wPx = pageEl.clientWidth;
		const hPx = pageEl.clientHeight;
		if (wPx <= 0 || hPx <= 0) return { ok: false, reason: tl("page {page} has no size on screen", { page }) };
		const wPt = this.pageWidthPt(page, wPx, hPx, probed.scaleFactor);
		const size = this.pageSize.get(page);
		if (wPt <= 0 || !size) return { ok: false, reason: tl("page {page} has not settled yet", { page }) };
		if (this.rotated.has(page)) {
			return { ok: false, reason: tl("page {page} is rotated, and ink on a rotated page is not supported", { page }) };
		}
		const pageCanvas = wholePageCanvasOf(pageEl);
		const k = pageCanvas && pageCanvas.width > 0 ? pageCanvas.width / wPt : null;
		const pxPerPt = k ?? (wPx / wPt) * (this.win.devicePixelRatio || 1);
		const vp = snipViewport(b, 8, wPt, size.hPt, pxPerPt, MAX_SNIP_PX);
		if (!vp) return { ok: false, reason: tl("the selection lies off the page") };
		const out = createEl("canvas");
		let hl = null as HTMLCanvasElement | null;
		try {
			out.width = Math.max(1, Math.round((vp.x1 - vp.x0) * vp.scale));
			out.height = Math.max(1, Math.round((vp.y1 - vp.y0) * vp.scale));
			const ctx = out.getContext("2d");
			if (!ctx) return { ok: false, reason: tl("the image could not be drawn") };
			ctx.fillStyle = "#ffffff";
			ctx.fillRect(0, 0, out.width, out.height);
			if (pageCanvas && k !== null) {
				ctx.drawImage(
					pageCanvas,
					vp.x0 * k,
					vp.y0 * k,
					(vp.x1 - vp.x0) * k,
					(vp.y1 - vp.y0) * k,
					0,
					0,
					out.width,
					out.height
				);
			}
			ctx.setTransform(1, 0, 0, 1, -vp.x0 * vp.scale, -vp.y0 * vp.scale);
			const strokes = this.strokes(page);
			const cam = { x: 0, y: 0, zoom: vp.scale };
			withInkDestination(pdfPageDestination(this.pageAssumption()), () => {
				if (strokes.some((s) => s.tool === "highlighter") && this.highlightLayered(page)) {
					hl = createEl("canvas");
					hl.width = out.width;
					hl.height = out.height;
					const hctx = hl.getContext("2d");
					if (hctx) {
						hctx.setTransform(1, 0, 0, 1, -vp.x0 * vp.scale, -vp.y0 * vp.scale);
						this.drawHighlights(hctx, cam, strokes);
						ctx.save();
						ctx.setTransform(1, 0, 0, 1, 0, 0);
						ctx.globalAlpha = HIGHLIGHTER_ALPHA;
						ctx.globalCompositeOperation = this.highlightMultiplies(page) ? "multiply" : "source-over";
						ctx.drawImage(hl, 0, 0);
						ctx.restore();
					}
					this.drawCommitted(ctx, cam, hctx ? strokes.filter((s) => s.tool !== "highlighter") : strokes);
				} else {
					this.drawCommitted(ctx, cam, strokes);
				}
			});
			const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/png"));
			if (!blob) return { ok: false, reason: tl("the image could not be encoded") };
			return { ok: true, bytes: new Uint8Array(await blob.arrayBuffer()), pageNumber: page };
		} finally {
			out.width = 0;
			out.height = 0;
			if (hl) {
				hl.width = 0;
				hl.height = 0;
			}
		}
	}

	function selectionBounds(this: PdfInkController, page: number): ReturnType<typeof unionBounds> {
		if (page !== this.selectionPage) return null;
		if (this.selected.length === 0) return null;
		const picked = new Set(this.selected);
		return unionBounds(
			this.strokes(page)
				.filter((s) => picked.has(s.id))
				.map((s) => s.bbox)
		);
	}

	function clearSelection(this: PdfInkController): void {
		if (this.selected.length === 0 && this.lassoPts.length === 0) return;
		const page = this.selectionPage;
		this.selected = [];
		this.lassoPts = [];
		this.selectionPage = 0;
		const pair = this.wetOn(page);
		const box = this.frameBox(page);
		if (pair && box) pair.wet.clear(box.widthPx, box.heightPx);
	}

	function dissolveSelection(this: PdfInkController): void {
		this.clearSelection();
		this.refreshStrip();
	}

	function drawLasso(this: PdfInkController, box: PageBox): void {
		const pair = this.wetOn(box.pageNumber);
		if (!pair) return;
		const ctx = pair.wetCanvas.getContext("2d");
		if (!ctx) return;
		const frame = this.selectionFrame(pair, box);
		if (!frame) return;
		const cam = frame.cam;
		ctx.clearRect(0, 0, box.widthPx, box.heightPx);
		ctx.save();
		if (frame.matrix) ctx.transform(...frame.matrix);
		ctx.strokeStyle = "#4b7bec";
		ctx.lineWidth = 1;
		if (this.lassoPts.length >= 2) {
			ctx.setLineDash([4, 4]);
			ctx.beginPath();
			ctx.moveTo(this.lassoPts[0]!.x * cam.zoom, this.lassoPts[0]!.y * cam.zoom);
			for (const q of this.lassoPts.slice(1)) ctx.lineTo(q.x * cam.zoom, q.y * cam.zoom);
			ctx.stroke();
		}
		const b = this.selectionBounds(box.pageNumber);
		if (b) {
			ctx.setLineDash([2, 3]);
			ctx.strokeRect(b.x * cam.zoom, b.y * cam.zoom, b.width * cam.zoom, b.height * cam.zoom);
		}
		ctx.restore();
		drawLinkButton(this, ctx, box, cam, b);
	}

	function deleteSelection(this: PdfInkController): boolean {
		const id = this.documentId();
		if (!id || this.selected.length === 0) return false;
		if (this.dragFrom) this.penUp();
		const all = this.opList();
		const picked = new Set(this.selected);
		const strokes = all.filter((s) => picked.has(s.id));
		if (strokes.length === 0) return false;
		const indices = strokes.map((s) => all.indexOf(s));
		if (!this.emit({ type: "remove", path: id, strokes, indices })) return false;
		this.clearSelection();
		this.refreshStrip();
		return true;
	}

	function lassoUp(this: PdfInkController, page: number): void {
		const pts = this.lassoPts;
		this.lassoPts = [];
		if (pts.length < 3) {
			const box = this.frameBox(page);
			if (box) this.drawLasso(box);
			return;
		}
		const bounds = polygonBounds(pts);
		this.selected = this.strokes(page)
			.filter((s) => strokeInLasso(s, pts, bounds))
			.map((s) => s.id);
		this.selectionPage = page;
		this.refreshStrip();
		const box = this.frameBox(page);
		if (box) this.drawLasso(box);
	}

	function copyToClipboard(this: PdfInkController): number {
		if (this.syntheticSources()) return 0;
		const id = this.documentId();
		if (!id || this.selected.length === 0) return 0;
		const chosen = new Set(this.selected);
		this.flushEditFrame(false);
		const strokes = this.strokes(this.selectionPage).filter((st) => chosen.has(st.id));
		const count = copyInk(strokes, id, null, "pdf", this.documentFile());
		const marker = count > 0 ? inkClipboardMarker() : null;
		if (marker !== null) {
			try {
				void this.win.navigator.clipboard?.writeText(marker).catch(() => {
				});
			} catch {
				/* empty */
			}
		}
		return count;
	}

	function copySelection(this: PdfInkController): void {
		landWaitingPastes(this);
		if (!this.identified) {
			this.notifyUnidentified();
			return;
		}
		const n = this.copyToClipboard();
		if (n === 0) {
			this.notify(tl("Handwriting: lasso some ink first"));
			return;
		}
		this.notify(tl("Handwriting: copied {n} stroke(s)", { n }));
		this.refreshStrip();
	}

	function deleteSelectionCommand(this: PdfInkController): boolean {
		landWaitingPastes(this);
		if (!this.identified) {
			this.notifyUnidentified();
			return false;
		}
		const deleted = this.deleteSelection();
		if (!deleted) this.notify(tl("Handwriting: lasso some ink first"));
		return deleted;
	}

	function cutSelectionCommand(this: PdfInkController): void {
		landWaitingPastes(this);
		if (!this.identified) {
			this.notifyUnidentified();
			return;
		}
		const n = this.cutSelection();
		if (n > 0 && this.selected.length > 0) {
			this.notify(tl("Handwriting: copied {count} stroke(s) but could not remove them - the lasso has been kept", { count: n }));
			return;
		}
		this.notify(n > 0 ? tl("Handwriting: cut {n} stroke(s)", { n }) : tl("Handwriting: lasso some ink first"));
	}

	function notifyUnidentified(this: PdfInkController): void {
		this.notify(tl("Handwriting: still identifying this PDF - try again in a moment"));
	}

	function cutSelection(this: PdfInkController): number {
		const n = this.copyToClipboard();
		if (n > 0) {
			if (keepCutOnDevice()) this.deleteSelection();
		}
		this.refreshStrip();
		return n;
	}

	const PASTE_STEP = 16;

	type PageSize = { wPt: number; hPt: number };

	const pageSizeSources = new WeakMap<PdfInkController, (pageNumber: number) => Promise<PageSize | null>>();
	export function setPdfPageSizeSource(controller: PdfInkController, source: (pageNumber: number) => Promise<PageSize | null>): void {
		pageSizeSources.set(controller, source);
	}

	function bringOntoPage(ink: readonly InkStroke[], page: PageSize, there: readonly InkStroke[]): void {
		const slack = 1e-6;
		const bounds = () => unionBounds(ink.map(drawnBox))!;
		let b = bounds();
		for (let tries = 0; tries < 4 && (b.width > page.wPt + slack || b.height > page.hPt + slack); tries++) {
			const k = Math.min(page.wPt / b.width, page.hPt / b.height);
			for (const s of ink) scaleStroke(s, k);
			b = bounds();
		}
		let x = Math.max(0, Math.min(b.x, page.wPt - b.width)), y = Math.max(0, Math.min(b.y, page.hPt - b.height));
		if (Math.abs(x - b.x) < slack && Math.abs(y - b.y) < slack) return;
		const first = ink[0]!.points;
		const onInk = () => there.some((s) => s.points.length === first.length && s.points.length > 0 &&
			Math.hypot(s.points[0]!.x - (first[0]!.x + x - b.x), s.points[0]!.y - (first[0]!.y + y - b.y)) < 1);
		while (onInk() && (x > 0 || y > 0)) {
			x = Math.max(0, x - PASTE_STEP);
			y = Math.max(0, y - PASTE_STEP);
		}
		const dx = x - b.x, dy = y - b.y;
		for (const s of ink) {
			for (const p of s.points) {
				p.x += dx;
				p.y += dy;
			}
			s.bbox.x += dx;
			s.bbox.y += dy;
		}
	}

	function pasteFromClipboard(this: PdfInkController): void {
		const id = this.documentId();
		if (!id) {
			this.notifyUnidentified();
			return;
		}
		if (clipboardSize() === 0) return;
		if (inkCopiedFrom() !== "pdf") {
			this.notify(tl("Handwriting: that ink was copied from a note - paste it on a note."));
			return;
		}
		const pasted = pasteInk(id, null, this.documentFile());
		if (pasted.some((st) => st.page === undefined)) {
			this.notify(tl("Handwriting: that ink was copied from a note - paste it on a note."));
			return;
		}
		const probed = this.probe();
		const pageCount = probed?.pages.length ?? 0;
		const lastPage = Math.max(...pasted.map((st) => st.page!));
		if (pageCount > 0 && lastPage > pageCount) {
			this.notify(
				tl("Handwriting: that ink is on page {lastPage}, and this PDF has {pageCount} - nothing was pasted.", { lastPage, pageCount })
			);
			return;
		}
		const sizes = new Map<number, PageSize>(), unread: number[] = [];
		for (const page of new Set(pasted.map((st) => st.page!))) {
			const box = probed?.pages.find((p) => p.pageNumber === page);
			if (box?.hasCanvas) this.pageWidthPt(page, box.widthPx, box.heightPx, probed?.scaleFactor ?? 0);
			const size = this.pageSize.get(page);
			if (size) sizes.set(page, size);
			else if (box) unread.push(page);
		}
		const paste: WaitingPaste = { id, pasted, sizes };
		const waiting = waitingPastes.get(this) ?? [];
		waitingPastes.set(this, waiting);
		waiting.push(paste);
		const source = pageSizeSources.get(this);
		if (!source || unread.length === 0) {
			landWaitingPastes(this, true, paste);
			return;
		}
		const read = unread.map(async (page) => {
			try {
				const size = await source(page);
				if (size) sizes.set(page, size);
			} catch {
				/* empty */
			}
		});
		runDetached(Promise.all(read).then(() => landWaitingPastes(this, true, paste)), "paste ink on a page not loaded yet");
	}

	interface WaitingPaste { id: string; pasted: InkStroke[]; sizes: Map<number, PageSize> }

	const waitingPastes = new WeakMap<PdfInkController, WaitingPaste[]>();

	export function landWaitingPastes(c: PdfInkController, select = true, upTo?: WaitingPaste): void {
		const waiting = waitingPastes.get(c) ?? [];
		for (let n = upTo ? waiting.indexOf(upTo) + 1 : waiting.length; n > 0; n--) landPaste(c, waiting.shift()!, select);
	}

	export function landPastesOn(plugin: Pick<HandwritingPlugin, "pdfInk" | "pdfIds">, id: string): void {
		for (const [root, c] of plugin.pdfInk) if (plugin.pdfIds.get(root) === id) landWaitingPastes(c);
	}

	export function landPastesAsAppGoes(panes: Iterable<PdfInkController>, select: boolean): void {
		for (const c of panes) {
			try {
				landWaitingPastes(c, select);
			} catch (err) {
				console.error("[handwriting] ink pasted on a PDF could not be laid in", err);
			}
		}
	}

	function landPaste(c: PdfInkController, { id, pasted, sizes }: WaitingPaste, select: boolean): void {
		for (const [page, size] of sizes) bringOntoPage(pasted.filter((st) => st.page === page), size, c.strokes(page));
		const added = c.emit({ type: "add", path: id, strokes: pasted });
		if (select) {
			c.clearSelection();
			const pages = new Set(pasted.map((st) => st.page!));
			if (added && pages.size === 1) {
				c.selected = pasted.map((st) => st.id);
				c.selectionPage = pasted[0]!.page!;
			}
		}
		c.refreshStrip();
		c.refresh();
		const box = select && c.selected.length > 0 ? c.frameBox(c.selectionPage) : null;
		if (box) c.drawLasso(box);
		if (!added) return;
		const n = pasted.length;
		c.notify(n === 1 ? tl("Handwriting: pasted 1 stroke") : tl("Handwriting: pasted {n} strokes", { n }));
	}

export function installPdfSelection(proto: PdfInkController): void {
	installMethods(proto, {
		selectionGrabbed,
		lassoDown,
		queueEditFrame,
		flushEditFrame,
		lassoMove,
		snipSelection,
		selectionBounds,
		clearSelection,
		dissolveSelection,
		drawLasso,
		deleteSelection,
		lassoUp,
		copyToClipboard,
		copySelection,
		deleteSelectionCommand,
		cutSelectionCommand,
		notifyUnidentified,
		cutSelection,
		pasteFromClipboard,
	});
}
