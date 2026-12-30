import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { HIGHLIGHTER_ALPHA } from "../ink/PenStyle";
import { InkOp, snapHistoryOps } from "../inline/InkHistory";
import { recolourEdits, recolourHex, recolourStands } from "../ink/InkRecolour";
import type { InkStroke, InkTool } from "../ink/Stroke";
import { SNAP_PREVIEW_CLASS } from "../inline/SnapPreview";
import { stripPenUp } from "../inline/StripPenChrome";
import { toPagePoint } from "./PageMap";
import { ProbedViewer, probeViewer } from "./PdfViewerProbe";
import { installMethods } from "../inline/InstallMethods";
import { isOwnLayerRecord } from "./PdfInkBand";
import { type Attached, INK_OVER_CLASS, type OpMode, OWN_CLASSES, OWN_TOOLBAR_SELECTOR, type PenFrame, PROBE_MAX_AGE_MS, removedByHistory, SYNC_MIN_GAP_MS, type PdfInkController } from "./PdfInkController";

declare module "./PdfInkController" {
	interface PdfInkController {
		penUp(ev?: PointerEvent, insideSync?: boolean): void;
		dressWet(attached: Attached | undefined): void;
		undressWet(attached: Attached | undefined): void;
		addFinalPoint(ev: PointerEvent, frame: PenFrame): void;
		landShape(id: string, freehand: InkStroke, shape: InkStroke): void;
		emitOp(op: InkOp, mode?: OpMode, sources?: ReadonlyMap<string, string>): boolean;
		recordOp(op: InkOp, target?: PdfInkController["editTarget"]): void;
		apply(op: InkOp, onlyPage?: number, mode?: OpMode, sources?: ReadonlyMap<string, string>): boolean;
		persistLive(): void;
		refreshPage(pageNumber: number): void;
		historyStep(redo: boolean): boolean;
		emit(op: InkOp): boolean;
		recolourInk(ids: readonly string[], tool: InkTool, color: string): boolean;
		probe(): ProbedViewer | null;
		isOwnMutation(record: MutationRecord): boolean;
		invalidateProbe(): void;
		dropOverlays(): void;
		scheduleThrottled(): void;
		schedule(): void;
		follow(to: Window): void;
	}
}

const historyHeld = new WeakMap<PdfInkController, string>();

export function holdHistory(controller: PdfInkController, id: string): void {
	historyHeld.set(controller, id);
}

export function releaseHistory(controller: PdfInkController): void {
	historyHeld.delete(controller);
}


	function penUp(this: PdfInkController, ev?: PointerEvent, insideSync = false): void {
		const penContact = this.frame !== null && !this.mouseStroke;
		const synced = endGesture.call(this, ev);
		if (penContact) this.armPenGone();
		if (synced) return;
		if (!insideSync) this.syncForTool();
	}

	function endGesture(this: PdfInkController, ev?: PointerEvent): boolean {
		this.flushEditFrame(false);
		const editTarget = this.editTarget;
		this.editTarget = null;
		this.endMetrics();
		stripPenUp(this.tools);
		if (diagnosticsEnabled()) this.tracePenUp(ev);
		const frame = this.frame;
		this.frame = null;
		try {
			const snapped = this.snapPreview?.holding === true || this.snapSealed;
			const drawing = this.panLast === null && this.spaceLineY === null && this.builder && !this.erasing;
			if (drawing && !snapped && ev?.type === "pointerup" && frame) this.addFinalPoint(ev, frame);
		} finally {
			this.pinchBridge.penLifted();
		}
		if (this.panLast !== null) {
			this.panLast = null;
			this.endPanDragCursor();
			return false;
		}
		if (this.spaceLineY !== null) {
			this.hideSpaceCursor();
			const spaceId = this.documentId();
			if (spaceId && this.spaceTotalDy !== 0 && this.spaceIds.length > 0) {
				this.recordOp({
					type: "move",
					path: spaceId,
					strokeIds: this.spaceIds,
					dx: 0,
					dy: this.spaceTotalDy,
				}, editTarget);
			}
			this.spaceLineY = null;
			this.spaceIds = [];
			this.persistLive();
			const spaceBox = this.frameBox(this.strokePageNumber);
			const spacePair = this.wetOn(this.strokePageNumber);
			if (spacePair && spaceBox) spacePair.wet.clear(spaceBox.widthPx, spaceBox.heightPx);
			return false;
		}
		const builder = this.builder;
		const page = this.strokePageNumber;
		const id = this.documentId();
		this.builder = null;
		this.snapSealed = false;
		this.wetFrom = null;
		this.wetBegun = false;
		const wasErasing = this.erasing;
		this.erasing = false;
		if (wasErasing) this.hideEraserCursor();
		if (this.dragFrom) {
			this.hideLassoCursor();
			this.dragFrom = null;
			const { dx, dy } = this.dragTotal;
			if (id && editTarget?.path === id && (dx !== 0 || dy !== 0) && editTarget.strokeIds.length > 0) {
				this.recordOp({ type: "move", path: id, strokeIds: editTarget.strokeIds, dx, dy }, editTarget);
			}
			this.persistLive();
			const box = this.frameBox(page);
			if (box) this.drawLasso(box);
			return false;
		}
		if (this.lassoPts.length > 0) {
			this.hideLassoCursor();
			this.lassoUp(page);
			return false;
		}
		if (wasErasing) {
			if (id && page > 0) this.recordErase(id);
			this.eraseFrom = null;
			this.persistLive();
			return false;
		}
		if (!builder || page <= 0 || !id) {
			this.clearSnapPreview();
			return false;
		}
		const stroke = builder.finish();
		const shown = stroke ? (this.snapPreview?.take([stroke]) ?? null) : null;
		this.clearSnapPreview();
		const attached = this.overlays.get(page);
		const pair = this.wetOn(page);
		const box = this.frameBox(page);
		if (!stroke) {
			this.clearWetTrail(page);
			return false;
		}
		if (shown) this.landShape(id, { ...stroke, page }, { ...shown, page, createdAt: stroke.createdAt });
		else this.emit({ type: "add", path: id, strokes: [{ ...stroke, page }] });
		if (pair && this.wetHighlighter) pair.wetCanvas.setCssProps({ opacity: "0" });
		this.sync();
		if (pair && box) {
			pair.wet.clearStroke(box.widthPx, box.heightPx);
			pair.tail.clear(box.widthPx, box.heightPx);
		}
		this.undressWet(attached);
		return true;
	}

	function dressWet(this: PdfInkController, attached: Attached | undefined): void {
		const layered = this.highlightLayered(this.wetHostPage);
		const washed = this.wetHighlighter && !layered;
		const alpha = washed ? String(HIGHLIGHTER_ALPHA) : "1";
		const pageEl = attached?.canvas.parentElement;
		if (this.pair && layered && pageEl && this.wetHostPage > 0 && this.overlays.get(this.wetHostPage) === attached) {
			this.seatPair(pageEl, this.wetHostPage);
		}
		if (this.pair) {
			this.pair.wetCanvas.setCssProps({ opacity: alpha });
			this.pair.headCanvas.setCssProps({ opacity: alpha });
		}
		this.washedPair = washed ? this.pair : null;
		attached?.canvas.toggleClass(INK_OVER_CLASS, this.wetHighlighter);
	}

	function undressWet(this: PdfInkController, attached: Attached | undefined): void {
		this.wetHighlighter = false;
		this.dressWet(attached);
	}

	function addFinalPoint(this: PdfInkController, ev: PointerEvent, frame: PenFrame): void {
		const builder = this.builder;
		if (!builder) return;
		const scroller = frame.scroller;
		const box = frame.boxes.find((b) => b.pageNumber === this.strokePageNumber);
		if (!box) return;
		const rect = scroller.getBoundingClientRect();
		const content = {
			x: ev.clientX - rect.left + scroller.scrollLeft,
			y: ev.clientY - rect.top + scroller.scrollTop,
		};
		const p = toPagePoint(box, frame.scale, content.x, content.y);
		if (!p) return;
		const pressure = this.wetFrom?.pressure ?? 0.5;
		const point = builder.add(p.x, p.y, pressure, ev.timeStamp);
		if (point) this.drawWet(box, point);
		const cam = this.cameraFor(box);
		const pair = this.wetOn(box.pageNumber);
		if (cam && pair) pair.wet.finishStroke(cam, this.strokeStyle);
	}

	function landShape(this: PdfInkController, id: string, freehand: InkStroke, shape: InkStroke): void {
		if (!this.apply({ type: "add", path: id, strokes: [shape] })) return;
		const all = this.allStrokes();
		const at = all.findIndex((s) => s.id === shape.id);
		for (const op of snapHistoryOps(id, freehand, [shape], at >= 0 ? at : all.length)) this.recordOp(op);
	}

	function emitOp(this: PdfInkController, op: InkOp, mode?: OpMode, sources?: ReadonlyMap<string, string>): boolean {
		if (this.syntheticSources()) return false;
		const owner = mode === "live" ? this.editTarget : op;
		const landed = op.type === "move" && owner && op.path === this.documentId()
			? this.linkHost?.()?.store.rememberMove(op, owner, "frame") : undefined;
		if (sources) this.onOp(op, mode, sources);
		else this.onOp(op, mode);
		landed?.();
		return true;
	}

	function recordOp(this: PdfInkController, op: InkOp, target?: PdfInkController["editTarget"]): void {
		if (this.syntheticSources()) return;
		const store = this.linkHost?.()?.store;
		if (op.type === "move" && target !== null && op.path === this.documentId()) {
			store?.rememberMove(op, target ?? op, "record");
		}
		this.history.record(op, store?.rememberInkStep(op), this.eraseFrom);
	}

	function apply(this: PdfInkController, op: InkOp, onlyPage?: number, mode: OpMode = "commit", sources?: ReadonlyMap<string, string>): boolean {
		if (!this.emitOp(op, mode, sources)) return false;
		if (mode === "live" || mode === "live-page") this.liveDirty = true;
		if (onlyPage === undefined) this.refresh();
		else this.refreshPage(onlyPage);
		return true;
	}

	function persistLive(this: PdfInkController): void {
		if (!this.liveDirty) return;
		this.liveDirty = false;
		const id = this.documentId();
		if (id) this.persist(id);
	}

	function refreshPage(this: PdfInkController, pageNumber: number): void {
		const attached = this.overlays.get(pageNumber);
		if (attached) attached.paintedCount = -1;
		this.schedule();
	}

	function historyStep(this: PdfInkController, redo: boolean): boolean {
		if (!this.idle || this.syntheticSources()) return false;
		if (historyHeld.get(this) === this.documentId()) return false;
		if (!this.identified || this.inkReady?.() === false || this.openingCarries?.()) return false;
		this.clearSelection();
		let refused = false;
		let move: InkOp | undefined;
		let op = this.history.take(redo, (next, recorded) => {
			const live = this.allStrokes();
			let valid = true;
			if (next.type === "move") {
				const store = this.linkHost?.()?.store;
				move = store?.moveStands(recorded, live, redo);
				valid = store ? !!move : next.strokeIds.every(id => live.some(st => st.id === id));
			} else if (next.type === "recolour") {
				valid = recolourStands(live, next.strokeIds, next.before);
			} else if (next.type === "remove" || next.type === "add" || next.type === "replace") {
				const store = this.linkHost?.()?.store;
				const here = new Set(live.map(st => st.id));
				const leaving = next.type === "replace" ? next.removed : next.type === "remove" ? next.strokes : [];
				const returning = next.type === "replace" ? next.inserted : next.type === "add" ? next.strokes : [];
				for (const st of leaving) if (!here.delete(st.id)) valid = false;
				if (leaving.length && store?.outgoingStands(next.path, leaving, live) === false) valid = false;
				const may = store?.allowReturn(next.path, returning);
				const took = next.type === "add" ? removedByHistory.get(next.strokes) : undefined;
				const back = returning.filter(st => {
					if (here.has(st.id) || (took && !took.has(st.id)) || may?.has(st.id) === false) return false;
					here.add(st.id);
					return true;
				});
				if (back.length < returning.length) {
					if (back.length && !leaving.length) {
						store?.followStep(returning, back);
						return back;
					}
					valid = false;
				}
			}
			refused = !valid;
			return valid;
		});
		if (!op) {
			if (refused) this.refreshStrip();
			return refused;
		}
		if (op.type === "remove") removedByHistory.set(op.strokes, new Set(op.strokes.map(st => st.id)));
		if (op.type === "replace") op = this.history.placeErase(op, this.allStrokes(), redo);
		if (!this.emitOp(move ?? op)) return false;
		if (!move) this.linkHost?.()?.store.markRemoval(op);
		this.refresh();
		this.refreshStrip();
		return true;
	}

	function emit(this: PdfInkController, op: InkOp): boolean {
		if (!this.apply(op)) return false;
		this.recordOp(op);
		return true;
	}

	function recolourInk(this: PdfInkController, ids: readonly string[], tool: InkTool, color: string): boolean {
		const hex = recolourHex(color);
		const id = this.documentId();
		if (hex === null || !id) return false;
		if (this.dragFrom) this.penUp();
		const edits = recolourEdits(this.allStrokes(), ids, tool, hex, this.unknownTool);
		if (edits.strokeIds.length === 0 || !this.emit({ type: "recolour", path: id, ...edits })) return false;
		this.refreshStrip();
		return true;
	}

	function probe(this: PdfInkController): ProbedViewer | null {
		const now = performance.now();
		if (this.probedValid && now - this.probedAt < PROBE_MAX_AGE_MS) {
			this.probeServed++;
			return this.probedCache;
		}
		this.probeReads++;
		this.probedCache = probeViewer(this.root, this.win);
		this.probedAt = now;
		this.probedValid = true;
		return this.probedCache;
	}

	function isOwnMutation(this: PdfInkController, record: MutationRecord): boolean {
		if (record.target === this.cursorEl) return true;
		if (record.target.instanceOf(Element)) {
			if (record.target.closest(OWN_TOOLBAR_SELECTOR)) return true;
			for (const cls of OWN_CLASSES) {
				if (record.target.classList.contains(cls)) return true;
			}
		}
		if (
			record.type === "attributes" &&
			record.attributeName === "class" &&
			record.target === this.boundScroller
		) {
			return true;
		}
		if (record.type === "childList") {
			const nodes = [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)];
			if (nodes.length > 0 && nodes.every((n) => (n as Partial<Element>).classList?.contains(SNAP_PREVIEW_CLASS) === true)) return true;
		}
		return isOwnLayerRecord(this, record);
	}

	function invalidateProbe(this: PdfInkController): void {
		this.probedValid = false;
	}

	function dropOverlays(this: PdfInkController): void {
		for (const attached of this.overlays.values()) {
			this.dropHighlightLayer(attached);
			attached.canvas.remove();
		}
		this.overlays.clear();
		this.dropPair();
	}


	function scheduleThrottled(this: PdfInkController): void {
		if (movedTo(this) !== null) {
			this.schedule();
			return;
		}
		const now = performance.now();
		const since = now - this.lastSyncAt;
		if (since >= SYNC_MIN_GAP_MS) {
			this.schedule();
			return;
		}
		if (this.trailingSync !== null) return;
		this.trailingSync = this.win.setTimeout(() => {
			this.trailingSync = null;
			this.schedule();
		}, SYNC_MIN_GAP_MS - since);
	}
	function schedule(this: PdfInkController): void {
		if (!this.mounted) return;
		const moved = movedTo(this);
		if (moved !== null && this.frame === null && this.builder === null && !this.erasing) {
			this.follow(moved);
			return;
		}
		if (this.syncQueued) return;
		this.syncQueued = true;
		const win = moved ?? this.win;
		win.requestAnimationFrame(() => {
			const now = paneWindow(this) ?? this.win;
			if (win !== this.win && win !== now) return;
			this.syncQueued = false;
			if (now !== this.win) {
				this.follow(now);
				return;
			}
			this.sync();
		});
	}

	const following = new WeakSet<PdfInkController>();

	function paneWindow(controller: PdfInkController): Window | null {
		const root = controller.root as HTMLElement | undefined;
		return root?.ownerDocument?.defaultView ?? null;
	}

	function movedTo(controller: PdfInkController): Window | null {
		const now = paneWindow(controller);
		return now !== null && now !== controller.win && !following.has(controller) ? now : null;
	}

	function follow(this: PdfInkController, to: Window): void {
		if (!this.mounted || to === this.win || following.has(this)) return;
		following.add(this);
		try {
			const from = this.win;
			if (this.frame !== null || this.builder !== null || this.erasing) this.penUp(undefined, true);
			if (this.trailingSync !== null) from.clearTimeout(this.trailingSync);
			this.trailingSync = null;
			const hideArmed = this.cursorTimer !== null;
			if (this.cursorTimer !== null) from.clearTimeout(this.cursorTimer);
			this.cursorTimer = null;
			if (this.editFrame !== null) from.cancelAnimationFrame(this.editFrame);
			this.editFrame = null;
			this.syncQueued = false;
			this.presentProbePending = false;
			this.win = to;
			if (hideArmed) this.cursorTimer = to.setTimeout(() => this.hideCursor(), 1000);
			if (this.boundScroller) this.bindTo(this.boundScroller);
		} finally {
			following.delete(this);
		}
		this.schedule();
	}

export function installPdfInkCommit(proto: PdfInkController): void {
	installMethods(proto, {
		penUp,
		dressWet,
		undressWet,
		addFinalPoint,
		landShape,
		emitOp,
		recordOp,
		apply,
		persistLive,
		refreshPage,
		historyStep,
		emit,
		recolourInk,
		probe,
		isOwnMutation,
		invalidateProbe,
		dropOverlays,
		scheduleThrottled,
		schedule,
		follow,
	});
}
