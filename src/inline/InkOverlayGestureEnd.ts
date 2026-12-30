import { stripPenUp } from "./StripPenChrome";
import { HIGHLIGHTER_ALPHA } from "../ink/PenStyle";
import type { InkStroke } from "../ink/Stroke";
import { eraseRemovalIndices } from "./InkHistory";
import { installMethods } from "./InstallMethods";
import { surfaceExtents } from "./SurfaceExtent";
import { eraseRides } from "../images/NoteImageAttach";
import { withoutRiders } from "../images/NoteImageFollow";
import { replaceMembers } from "./InkAttachments";
import { cutSource } from "./InlineInkStoreCommit";
import { tracePinDrop } from "../diag/InkActionRows";
import { inlineInk, instances, metrics, type InkOverlayPlugin } from "./InkOverlay";
import { contactEnds } from "./PageUnderPen";

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		strokeAbandoned(): void;
		contactEndedWithoutLift(replayBand: boolean): void;
		endLiveGestureForHistory(): void;
		rollbackLiveGesture(): void;
		restoredByRollback(path: string): void;
		cancelFingerInkForPinch(): void;
		resetGestureState(): void;
		clearAllInk(path: string): number | null;
	}
}

	function strokeAbandoned(this: InkOverlayPlugin): void {
		const replayBand = this.bandSyncDeferred;
		stripPenUp(this.mobileTools, this.noteZoomControls);
		this.resetGestureState();
		this.contactEndedWithoutLift(replayBand);
	}

	function contactEndedWithoutLift(this: InkOverlayPlugin, replayBand: boolean): void {
		if (replayBand) this.scheduleRepaint("scroll");
		this.replayDeferredResize();
		this.drawOwedLines();
		if (this.canvasOffResetPending) this.retryCanvasOffReset();
		else if (!this.canvasMode) this.scheduleCanvasOffLand?.();
		else {
			const place = (): void => {
				const centre = this.zoomCentre;
				this.retryCanvasOffReset();
				if (this.zoomCentre !== centre) this.scheduleRepaint("canvas-mode");
			};
			if (!this.inUpdate) place();
			else {
				const path = this.filePath(), generation = this.viewportGeneration;
				queueMicrotask(() => {
					if (!this.retiring && this.container && !this.inUpdate && this.filePath() === path && this.viewportGeneration === generation) place();
				});
			}
		}
		if (this.pinchGive?.paused) this.resumePinchGive();
		this.wet.clear(this.cssWidth, this.cssHeight);
		this.highlightWet.clear(this.cssWidth, this.cssHeight);
		this.highlightWetCanvas.setCssStyles({ opacity: String(HIGHLIGHTER_ALPHA) });
		this.tail.clearAll(this.cssWidth, this.cssHeight);
		this.tail.prepareLive(null, null);
	}

	function endLiveGestureForHistory(this: InkOverlayPlugin): void {
		const blockErase = this.blockContact?.holdsCopy === true;
		if (!blockErase && this.mode !== "erase" && this.mode !== "lasso" && this.mode !== "space") return;
		const replayBand = this.bandSyncDeferred;
		this.resetGestureState();
		this.stopFrameTicker();
		if (this.router?.abandonActiveStroke()) {
			stripPenUp(this.mobileTools, this.noteZoomControls);
		}
		this.contactEndedWithoutLift(replayBand);
	}

	function rollbackLiveGesture(this: InkOverlayPlugin): void {
		const eraseIdentity = this.eraseHistoryIdentity, dragIdentity = this.dragHistoryIdentity;
		this.eraseHistoryIdentity = null;
		this.dragHistoryIdentity = null;
		const erasePath = eraseIdentity && this.erased.length ? inlineInk.pathForHistoryIdentity(eraseIdentity) : null;
		if (erasePath) {
			const rec = inlineInk.record(erasePath);
			const on = new Set(inlineInk.strokes(erasePath).map((s) => s.id));
			const pieces = [...this.erasePieces];
			const back: Array<{ stroke: InkStroke; index: number }> = [];
			const out: string[] = [];
			for (const e of this.erased) {
				const own = pieces.filter((id) => cutSource(rec, id) === e.stroke.id);
				if (own.some((id) => !on.has(id))) continue;
				out.push(...own);
				back.push(e);
			}
			inlineInk.takeLive(erasePath, out, true);
			inlineInk.applyAddLive(
				erasePath,
				back.map((e) => e.stroke),
				eraseRemovalIndices(this.eraseFrom, back), true
			);
			const list = inlineInk.attachments(erasePath);
			if (list.length && pieces.length) {
				const live = new Set(rec.strokes.map(s => s.id));
				const absent = [...pieces, ...this.erased.map(e => e.stroke.id)].filter(id => !live.has(id));
				const rides = withoutRiders(list, absent);
				const next = replaceMembers(rides, new Map(absent.map(id => [id, [] as string[]])));
				if (next.length !== list.length || next.some((a, i) => a !== list[i])) {
					inlineInk.setAttachments(erasePath, next, false, true);
				}
			}
			this.restoredByRollback(erasePath);
		}
		const total = this.dragTotal, refused = total?.refused;
		const moved = total && { dx: total.dx - (refused?.dx ?? 0), dy: total.dy - (refused?.dy ?? 0) };
		const dragPath = dragIdentity && moved && (moved.dx !== 0 || moved.dy !== 0) && this.dragIds.length
			? inlineInk.pathForHistoryIdentity(dragIdentity) : null;
		if (dragPath && moved) {
			surfaceExtents.movingInk(dragPath, this.dragIds, inlineInk.record(dragPath).strokes);
			inlineInk.moveStrokes(dragPath, this.dragIds, -moved.dx, -moved.dy, true);
			this.restoredByRollback(dragPath);
		}
		this.dragIds = [];
	}

	function restoredByRollback(this: InkOverlayPlugin, path: string): void {
		inlineInk.save(path);
		this.frontierCache.invalidate(path);
		this.repaintPath(path);
		if (path === this.filePath()) this.scheduleRepaint();
	}

	function cancelFingerInkForPinch(this: InkOverlayPlugin): void {
		metrics.end(performance.now(), this.tail?.resizeTotal);
		this.stopFrameTicker();
		this.strokePenGesture = false;
		this.strokeAbandoned();
	}

	function resetGestureState(this: InkOverlayPlugin): void {
		this.rollbackSpaceMove();
		this.rollbackLiveGesture();
		this.clearSnapPreview();
		this.frame.cancel();
		this.releaseHeldFontRef();
		this.owedNoteMove = 0;
		this.bandSyncDeferred = false;
		this.bandGrowthMayWait = false;
		this.snapChip?.dismiss();
		this.builder = null;
		const inBlock = this.blockContact;
		inBlock?.cancel();
		this.blockContact = null;
		this.eraserBlocks?.cancel();
		this.eraserBlocks = null;
		if (inBlock) this.router?.refreshRect();
		contactEnds(this);
		this.mode = "ink";
		this.erased = [];
		this.erasePieces.clear();
		this.eraseFrom = [];
		this.eraseWhole = false;
		this.selection.clear();
		this.lassoPts = [];
		this.lassoActive = false;
		if (this.pinPress) tracePinDrop(this.pinchHeld(), false, "reset");
		this.pinPress = null;
		this.attachPress = null;
		this.dragFrom = null;
		this.dragTotal = null;
		this.dragBox = null;
		this.spaceLineY = null;
		this.spaceIds = [];
		this.spaceBounds = null;
		this.spacePlan = null;
		this.spaceTotalDy = 0;
		this.spaceRows = null;
		this.spaceSteps = [];
		this.panLast = null;
		this.mouseStroke = false;
		this.selectionDeleteKeys.reset();
		this.hidePenCursor();
		this.hideEraserCursor();
	}

	function clearAllInk(this: InkOverlayPlugin, path: string): number | null {
		if (this.filePath() !== path) return null;
		this.endLiveGestureForHistory();
		endLiveGesturesOn(path);
		const strokes = [...inlineInk.strokes(path)];
		if (strokes.length === 0) return 0;
		const indices = strokes.map((_, i) => i);
		const { images } = eraseRides(inlineInk, path, strokes, []);
		inlineInk.applyRemove(path, strokes.map(s => s.id));
		if (images) {
			this.dispatchInk({ type: "replace", path, removed: strokes, removedAt: indices, inserted: [], insertedAt: [], images });
		} else this.dispatchInk({ type: "remove", path, strokes, indices });
		surfaceExtents.oweShrinkXForClear(path);
		if (this.selection.clear()) this.redrawSelectionUI();
		this.scheduleRepaint();
		this.repaintPath(path);
		return strokes.length;
	}

export function endLiveGesturesOn(path: string): void {
	for (const p of instances) if (p.filePath() === path) p.endLiveGestureForHistory();
}

export function endBlockErasesOn(pageId: string): void {
	for (const p of instances) if ((p.blockContact?.holdsCopy === true && p.blockContact.pageId === pageId) || p.eraserBlocks?.holds(pageId)) p.endLiveGestureForHistory();
}

export function installGestureEnd(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		strokeAbandoned,
		contactEndedWithoutLift,
		endLiveGestureForHistory,
		rollbackLiveGesture,
		restoredByRollback,
		cancelFingerInkForPinch,
		resetGestureState,
		clearAllInk,
	});
}
