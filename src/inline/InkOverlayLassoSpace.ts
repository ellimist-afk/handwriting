import { cornerBox, enclosesImage, pageImages } from "../images/NoteImageSelection";
import { grabImages, previewImages, putImages, projectImages, type ImageGrab } from "../images/NoteImageTransform";
import { isRide, ties } from "../images/NoteImageFollow";
import { imageOp, type ImageChange } from "../images/NoteImageStore";
import { installMethods } from "./InstallMethods";
import type { Text } from "@codemirror/state";
import { isolateHistory } from "@codemirror/commands";
import { Keymap, Notice } from "obsidian";
import { CameraState } from "../camera/coordinates";
import { anchorTop } from "./DocumentTop";
import { tipMode } from "./TipMode";
import { blankLinesAbove, boundsOf, lineSteps, sameRowSides, strokeIdsBelow, sweptRect, InsertSpaceRows, nearestSpaceBoundary, type SpaceBoundary, canSplitParagraph, spaceProtectedBlocks } from "./InsertSpace";
import { BBox, InkStroke } from "../ink/Stroke";
import { drawStroke } from "../ink/StrokeRenderer";
import { PenSample, TAP_MAX_MOVE_PX } from "../input/PointerRouter";
import { padBBox, pointInBBox, unionBounds } from "../objects/Selection";
import { inkRevision } from "../ink/StrokeRev";
import { strokeById } from "./LineAnchor";
import { inkApplied, inkEffect, type InkOp } from "./InkHistory";
import { surfaceExtents } from "./SurfaceExtent";
import { MAX_BACKING_AREA, noteToVisual, visualToNote } from "./ZoomScale";
import { HIGHLIGHTER_ALPHA } from "../ink/PenStyle";
import { committedFloorFor, inlineInk, instances, SELECTION_GRAB_PAD, type InkOverlayPlugin } from "./InkOverlay";
import { washedStripEnd } from "./InkOverlayPenSupport";
import { attachGroup, isOpaqueAttachment, targetsNote } from "./InkAttachments";
import type { Point2 } from "../ink/Smoothing";
import {
	ATTACH_BUTTON_DRAW_PX,
	attachButtonPoint,
	attachButtonShown,
	beginTransform,
	handleInput,
	handlesShown,
	hitAttachButton,
	hitTransformHandle,
	leftLimit,
	pictureMatrix,
	rightLimit,
	stepTransform,
	transformedBox,
	transformEdits,
	transformStorePoint,
	widthRange,
	type HandleInput,
	type TransformEdits,
	type TransformGesture,
	type TransformHandle,
	type TransformParams,
} from "./LassoTransform";
import { openNoteLink } from "./NoteLinkTap";
import { NO_CHROME, attachButtonAttached, attachChromeOf, attachPinsOf, hitPin, iconAt, narrowedTo, overlayColours, paintAttachChrome, selectionChips, syncWithoutChrome, toggleAttach, draggedPinPoint, type AttachPin } from "./AttachDecoration";
import { hideAttachTip, rewordAttachTip, showAttachTip } from "./AttachTip";
import { tl as tlText } from "../i18n/tl";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { boxNote, n1, traceLasso, tracePinDrop, traceSelectionChange, transformKind } from "../diag/InkActionRows";
import { blockLassoChrome, blockSelection, blockSelectionUnder } from "./InkOverlayBlockLasso";
import { placedBlockPlaces } from "./InkOverlayLineAnchors";

export type SpaceSnapshot = {
	images?: ImageGrab;
	kind: "space" | "lasso";
	col: number;
	ids: ReadonlySet<string>;
	source: readonly InkStroke[];
	staying: readonly InkStroke[];
	moving: readonly InkStroke[];
	box: BBox;
	painted: number;
	amberAll: readonly InkStroke[];
	amber: readonly InkStroke[];
	amberAt: { x: number; y: number; zoom: number; w: number; h: number; scale: number };
	band: unknown;
	left: number;
	canvas: HTMLCanvasElement | null;
	tailCtx: CanvasRenderingContext2D | null;
	top: number;
	lo: number;
	done: number;
	bottom: number;
	at: CameraState;
	x: number;
	y: number;
	zoom: number;
	backing: number;
	w: number;
	h: number;
	transform?: { gesture: TransformGesture; input: HandleInput; r: number } | null;
	floorScale?: number;
};

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		pruneSelectionOnInkChange(path: string): void;
		strokesHere(): readonly InkStroke[];
		selectionBounds(): BBox | null;
		selectionFrame(): { box: BBox; step?: TransformParams } | null;
		lassoDown(sample: PenSample, input?: HandleInput): void;
		lassoMove(samples: PenSample[], shift?: boolean): void;
		transformHandleAt(w: Point2, input: HandleInput): TransformHandle | null;
		attachButtonShownHere(): boolean;
		attachButtonAt(w: Point2, input: HandleInput): boolean;
		attachPress?: { from: Point2; last: Point2; input: HandleInput; cancelled: boolean } | null;
		attachPinAt(w: Point2, input: HandleInput): AttachPin | null;
		selectionContactAt(w: Point2, input: HandleInput): "pin" | "button" | "handle" | "box" | null;
		selectionTouchClaim(s: { x: number; y: number }): boolean | "pin";
		pinPress?: { id: string; from: Point2; last: Point2; moved: boolean; at: Point2 } | null;
		leftWall?: number;
		rightWall?: number;
		attachHover(sample: PenSample, pointerType?: string): void;
		attachHoverOff(drop?: boolean): void;
		commitLiveDrag(): void;
		lassoUp(cancelled?: boolean, ev?: PointerEvent): void;
		linkPress?: string | null;
		spaceTextBoundary(y: number, direction: -1 | 1): SpaceBoundary | null;
		planSpace(y: number): SpaceBoundary | null;
		previewSpace(plan: SpaceBoundary, known?: ReturnType<InsertSpaceRows["get"]>): NonNullable<InkOverlayPlugin["spacePreview"]>;
		spaceTime?: ((part: string, ms: number) => void) | null;
		selBoundsKept?: { path: string; rev: number; ink: number; fgen: number; gen: number; box: BBox | null } | null;
		selBoundsCounts?: { calls: number; kept: number; visited: number; selected: number };
		queueSpaceFeedback(y: number): void;
		clearSpaceFeedback(redraw?: boolean): void;
		spaceDown(sample: PenSample, _ev: PointerEvent): void;
		spaceMove(samples: PenSample[]): void;
		spaceUp(): void;
		spaceTextChange(plan: (SpaceBoundary & { doc: Text }) | null, applied: number): { changes: { from: number; to: number; insert: string } | null; dy: number; lines: number };
		dissolveSelection(): void;
		queueTailShrink(): void;
		shrinkTailNow(): void;
		spaceDrawItems(preview: NonNullable<InkOverlayPlugin["spacePreview"]>, cam: CameraState): { stroke: InkStroke; color: string }[];
		buildSpaceDrawItems(preview: NonNullable<InkOverlayPlugin["spacePreview"]>, cam: CameraState): { stroke: InkStroke; color: string }[];
		redrawSelectionUI(rows?: ReturnType<InsertSpaceRows["get"]>): void;
		rollbackSpaceMove(): void;
		committedStrokes(strokes: readonly InkStroke[]): readonly InkStroke[];
		beginSpaceSnapshot(here: readonly InkStroke[]): boolean;
		beginLassoSnapshot(here: readonly InkStroke[]): boolean;
		endSpaceSnapshot(): SpaceSnapshot | null;
		spaceAmber(snap: SpaceSnapshot, cam: CameraState): readonly InkStroke[];
		drawSpacePicture(snap: SpaceSnapshot, cam: CameraState): void;
		rasterSpacePicture(snap: SpaceSnapshot, cam: CameraState, shift: number, boxTop: number, boxBottom: number, shiftX?: number, boxLeft?: number, boxRight?: number): void;
		rasterSpaceRows(snap: SpaceSnapshot, to: number): void;
		spaceSnapshot?: SpaceSnapshot | null;
		spacePictureReach?: number;
	}
}

export const SELECTION_COLOR = "#7f9cf5";
const STAYING_COLOR = "#d98b00";
const SPACE_ROWS_CHUNK = 64;

const LASSO_MIN_STEP_PX = 2;

function topWallRoom(box: BBox | null): number {
	return box ? Math.min(0, -box.y) : -Infinity;
}

function leftWallRoom(box: BBox | null, wall = 0): number {
	return box ? Math.min(0, wall - box.x) : -Infinity;
}

function rightWallRoom(box: BBox | null, wall = Infinity): number {
	return box ? Math.max(0, wall - box.x - box.width) : Infinity;
}

function shownLassoOffset(total: { dx: number; dy: number }, box: BBox, k: number, wall?: number, right?: number): { x: number; y: number } {
	const x = Math.round(total.dx * k), y = Math.round(total.dy * k);
	return { x: x / k < leftWallRoom(box, wall) ? Math.ceil(total.dx * k) : x / k > rightWallRoom(box, right) ? Math.floor(total.dx * k) : x, y: y / k < topWallRoom(box) ? Math.ceil(total.dy * k) : y };
}

function queueSelectionPreview(o: InkOverlayPlugin): void {
	if (o.selectionPreviewRaf != null) return;
	o.selectionPreviewRaf = o.winRef.requestAnimationFrame(() => {
		o.selectionPreviewRaf = null;
		if (!o.container) return;
		o.redrawSelectionUI();
	});
}

function dropSelectionPreview(o: InkOverlayPlugin): boolean {
	const id = o.selectionPreviewRaf;
	if (id == null) return false;
	o.selectionPreviewRaf = null;
	o.winRef.cancelAnimationFrame(id);
	return true;
}

function spaceRowsOf(o: InkOverlayPlugin): InsertSpaceRows {
	const rows = (o.spaceRowsCache ??= new InsertSpaceRows());
	const px = o.view.defaultLineHeight / o.scale;
	rows.letterPx = px > 0 && Number.isFinite(px) ? px : undefined;
	return rows;
}

function samePlan(a: SpaceBoundary, b: SpaceBoundary): boolean {
	return a.y === b.y && a.from === b.from && a.lineHeight === b.lineHeight &&
		a.text === b.text && a.blockFallback === b.blockFallback;
}

	function pruneSelectionOnInkChange(this: InkOverlayPlugin, path: string): void {
		if (path !== this.filePath() || this.selection.isEmpty || blockSelection(this)) return;
		const before = this.selection.size;
		this.selection.prune(
			new Set(inlineInk.strokes(path).map((stroke) => stroke.id)),
			new Set(this.selection.boxIds),
			new Set(inlineInk.images(path).map(i => i.id))
		);
		if (this.selection.size === before) return;
		this.redrawSelectionUI();
		this.refreshStrip();
	}

	function strokesHere(this: InkOverlayPlugin): readonly InkStroke[] {
		const path = this.filePath();
		return path ? this.noteStrokes(path) : [];
	}

	function selectionFrame(this: InkOverlayPlugin): { box: BBox; step?: TransformParams } | null {
		const held = this.spaceSnapshot, turning = held?.kind === "lasso" ? held.transform : null;
		if (turning && !this.selection.isEmpty) return { box: cornerBox(turning.gesture.box, this.selection.imageIds.length), step: turning.gesture.accepted };
		const box = this.selectionBounds();
		return box ? { box: cornerBox(box, this.selection.imageIds.length) } : null;
	}

	function selectionBounds(this: InkOverlayPlugin): BBox | null {
		const held = this.spaceSnapshot, turning = held?.kind === "lasso" ? held.transform : null;
		if (turning && !this.selection.isEmpty) return transformedBox(turning.gesture.box, turning.gesture.accepted);
		const frozen = this.dragBox;
		const pictured = this.spaceSnapshot?.kind === "lasso" && !this.selection.isEmpty;
		if (frozen && this.dragTotal && (pictured || this.selection.size === frozen.size)) {
			const { box } = frozen;
			return { x: box.x + this.dragTotal.dx, y: box.y + this.dragTotal.dy, width: box.width, height: box.height };
		}
		const sel = this.selection, path = this.filePath(), c = (this.selBoundsCounts ??= { calls: 0, kept: 0, visited: 0, selected: 0 });
		c.calls++;
		if (!path || sel.isEmpty) return null;
		const anchors = this.lineAnchors, ink = inkRevision(), kept = this.selBoundsKept;
		if (!sel.imageIds?.length && kept && kept.path === path && kept.rev === sel.revision && kept.ink === ink && kept.fgen === anchors.follow.generation && kept.gen === anchors.generation) {
			c.kept++;
			return kept.box;
		}
		const list = inlineInk.strokes(path), boxes: BBox[] = [];
		for (const id of sel.strokeIds) {
			c.visited++;
			const s = strokeById(list, id);
			const shown = s ? anchors.shownOne(s) : null;
			if (!shown) continue;
			c.selected++;
			boxes.push(shown.bbox);
		}
		if (sel.imageIds?.length) for (const i of pageImages(this, inlineInk)) {
			if (sel.hasImage(i.id)) boxes.push({ x: i.x, y: i.y, width: i.width, height: i.height });
		}
		const box = unionBounds(boxes);
		this.selBoundsKept = { path, rev: sel.revision, ink, fgen: anchors.follow.generation, gen: anchors.generation, box };
		return box;
	}

	function transformHandleAt(this: InkOverlayPlugin, w: Point2, input: HandleInput): TransformHandle | null {
		if (this.dragTotal || this.lassoActive || (!this.selection.imageIds.length && !handlesShown(selectedKinds(this)))) return null;
		const bounds = this.selectionBounds();
		return bounds ? hitTransformHandle(cornerBox(bounds, this.selection.imageIds.length), this.camera.snapshot.zoom, w, input, this.cssScale) : null;
	}

	function attachButtonShownHere(this: InkOverlayPlugin): boolean {
		const path = this.filePath();
		if (!path || this.selection.isEmpty) return false;
		if (this.selection.imageIds.length) return !this.lassoActive && !this.dragTotal && this.spaceSnapshot?.kind !== "lasso";
		const chips = selectionChips(this, inlineInk.attachments(path));
		return attachButtonShown({
			attach: chips.attach,
			detach: chips.detach,
			kinds: selectedKinds(this),
			lassoActive: this.lassoActive,
			moving: this.dragTotal !== null || this.spaceSnapshot?.kind === "lasso",
		});
	}

	function attachButtonAt(this: InkOverlayPlugin, w: Point2, input: HandleInput): boolean {
		if (!this.attachButtonShownHere()) return false;
		const bounds = this.selectionBounds();
		return bounds !== null && hitAttachButton(bounds, this.camera.snapshot.zoom, w, input, this.cssScale);
	}

	function toggleAttachHere(overlay: InkOverlayPlugin): void {
		const path = overlay.filePath();
		if (!path) return;
		if (toggleAttach(overlay, inlineInk.attachments(path)) !== null) overlay.redrawSelectionUI();
	}

	function attachPinAt(this: InkOverlayPlugin, w: Point2, input: HandleInput): AttachPin | null {
		const path = this.view?.state ? this.filePath() : null;
		if (!path) return null;
		const list = inlineInk.attachments(path);
		if (list.length === 0) return null;
		const zoom = this.camera.snapshot.zoom, selected = selectionChips(this, list).groupIds;
		for (const pin of attachPinsOf(this, list, inlineInk.strokes(path), inlineInk.generation(path))) {
			if (input === "pen" && !selected.includes(pin.id)) continue;
			if (hitPin(pin.at, zoom, w, input, this.cssScale)) return pin;
		}
		return null;
	}

	function selectionContactAt(this: InkOverlayPlugin, w: Point2, input: HandleInput): "pin" | "button" | "handle" | "box" | null {
		if (this.attachPinAt(w, input)) return "pin";
		const bounds = this.selection.isEmpty ? null : this.selectionBounds();
		if (!bounds) return null;
		if (this.attachButtonAt(w, input)) return "button";
		if (this.transformHandleAt(w, input) !== null) return "handle";
		return pointInBBox(w.x, w.y, padBBox(bounds, visualToNote(SELECTION_GRAB_PAD, this.scale))) ? "box" : null;
	}

	function selectionTouchClaim(this: InkOverlayPlugin, s: { x: number; y: number }): boolean | "pin" {
		const c = this.selectionContactAt(this.camera.screenToWorld(s.x, s.y), "touch");
		return c === "pin" ? "pin" : c !== null || blockSelectionUnder(this, s);
	}

	function attachHover(this: InkOverlayPlugin, sample: PenSample, pointerType?: string): void {
		const w = this.camera.screenToWorld(sample.x, sample.y);
		const input = handleInput(pointerType ?? "pen");
		const on = input !== "touch" && this.attachButtonAt(w, input);
		if (!on) {
			this.attachHoverOff();
			return;
		}
		const bounds = this.selectionBounds();
		const body = (this.container as { ownerDocument?: { body?: HTMLElement } } | null)?.ownerDocument?.body;
		if (!bounds || !body?.createDiv) return;
		const cam = this.camera.snapshot, p = attachButtonPoint(bounds, cam.zoom, this.cssScale);
		const r = noteToVisual(ATTACH_BUTTON_DRAW_PX / 2 / this.cssScale, this.cssScale);
		const cx = this.lastSyncRectLeft + noteToVisual((p.x - cam.x) * cam.zoom, this.cssScale);
		const cy = this.lastSyncRectTop + noteToVisual((p.y - cam.y) * cam.zoom, this.cssScale);
		const path = this.filePath();
		const detaches = !!path && attachButtonAttached(selectionChips(this, inlineInk.attachments(path)));
		showAttachTip(this, body, cx - r, cy - r, 2 * r, detaches);
	}

	function attachHoverOff(this: InkOverlayPlugin): void {
		hideAttachTip(this);
	}

	function lassoDown(this: InkOverlayPlugin, sample: PenSample, input: HandleInput = "pen"): void {
		this.showLassoCursor(sample);
		const w = this.camera.screenToWorld(sample.x, sample.y);
		this.attachPress = null;
		if (this.pinPress) tracePinDrop(this.pinchHeld(), false, "never lifted");
		this.pinPress = null;
		const pin = this.attachPinAt(w, input);
		if (pin) {
			const path = this.filePath(), a = path ? inlineInk.attachments(path).find((x) => x.id === pin.id) : undefined;
			if (a && !isOpaqueAttachment(a) && !a.strokeIds.every((id) => this.selection.hasStroke(id))) {
				this.selection.selectExactly([...a.strokeIds]);
				this.refreshStrip();
			}
			this.pinPress = { id: pin.id, from: w, last: w, moved: false, at: pin.at };
			this.redrawSelectionUI();
			return;
		}
		if (this.attachButtonAt(w, input)) {
			this.attachPress = { from: w, last: w, input, cancelled: false };
			return;
		}
		const handle = this.transformHandleAt(w, input);
		const notePath = this.filePath(), narrow = !handle && notePath ? narrowedTo(this, inlineInk.attachments(notePath), inlineInk.strokes(notePath), w.x, w.y, visualToNote(SELECTION_GRAB_PAD, this.scale)) : null;
		if (narrow) this.selection.selectExactly(narrow);
		const bounds = this.selectionBounds();
		if (
			bounds &&
			(handle !== null || pointInBBox(w.x, w.y, padBBox(bounds, visualToNote(SELECTION_GRAB_PAD, this.scale))))
		) {
			this.dragFrom = { x: w.x, y: w.y };
			this.dragTotal = { dx: 0, dy: 0 };
			this.dragBox = { box: { ...bounds }, size: this.selection.size };
			this.leftWall = leftLimit(this);
			this.rightWall = rightLimit(this);
			this.dragIds = [...this.selection.strokeIds];
			const here = this.filePath();
			this.dragHistoryIdentity = here ? inlineInk.captureHistoryIdentity(here) : null;
			if (this.beginLassoSnapshot(this.strokesHere()) && handle !== null)
				this.spaceSnapshot!.transform = { gesture: beginTransform(bounds, handle, w, this.camera.snapshot.zoom, widthRange(this.spaceSnapshot!.moving)), input, r: 1 };
			if (diagnosticsEnabled()) {
				const held = this.spaceSnapshot?.kind === "lasso" ? this.spaceSnapshot : null;
				traceLasso(this, inlineInk, `drag start: ${held?.transform ? (handle === "rotate" ? "turn" : "size") : "move"}, ${this.dragIds.length} strokes, picture=${held ? "yes" : "no"}, ${boxNote(bounds)}`);
			}
			return;
		}
		const icon = iconAt(this, w.x, w.y, 0);
		this.linkPress = icon?.noteLink ? icon.id : null;
		this.selection.clear();
		this.lassoActive = true;
		this.lassoPts = [w];
		if (this.strokesHere().length === 0 && !pageImages(this, inlineInk).length) {
			this.sayIfPageEmpty(this.filePath(), "select");
		}
		this.redrawSelectionUI();
	}

	function lassoMove(this: InkOverlayPlugin, samples: PenSample[], shift = false): void {
		const last = samples[samples.length - 1];
		if (!last) return;
		const pinPress = this.pinPress;
		if (pinPress) {
			const w = this.camera.screenToWorld(last.x, last.y), pad = visualToNote(SELECTION_GRAB_PAD, this.scale);
			pinPress.last = w;
			if (!pinPress.moved && Math.hypot(w.x - pinPress.from.x, w.y - pinPress.from.y) > pad) pinPress.moved = true;
			if (pinPress.moved) this.redrawSelectionUI();
			return;
		}
		const press = this.attachPress;
		if (press) {
			if (press.cancelled) return;
			const w = this.camera.screenToWorld(last.x, last.y), pad = visualToNote(SELECTION_GRAB_PAD, this.scale);
			press.last = w;
			if (Math.hypot(w.x - press.from.x, w.y - press.from.y) > pad) press.cancelled = true;
			return;
		}

		if (this.dragFrom && this.dragTotal) {
			const path = this.filePath();
			if (!path) return;
			if (this.selection.isEmpty) return;
			const w = this.camera.screenToWorld(last.x, last.y);
			const held = this.spaceSnapshot, turning = held?.kind === "lasso" ? held.transform : null;
			if (turning) {
				const previous = turning.gesture.accepted;
				const next = stepTransform(turning.gesture, w, { shift, input: turning.input, k: this.camera.snapshot.zoom * (this.committedBacking ?? 0), left: this.leftWall, right: this.rightWall });
				const images = held?.kind === "lasso" ? held.images : undefined;
				if (images?.before.some((i, n) => {
					const at = images.display?.[n] ?? i, b = transformedBox(at, next);
					return Math.min(b.width, b.height) < 0.005 || b.x + b.width > Math.max(this.rightWall ?? Infinity, at.x + at.width) + 0.01;
				})) {
					turning.gesture.accepted = previous;
				}
				if (!this.repaintQueued || this.pinchPreview) queueSelectionPreview(this);
				return;
			}
			const before = this.selectionBounds();
			const dx = Math.min(Math.max(w.x - this.dragFrom.x, leftWallRoom(before, this.leftWall)), rightWallRoom(this.dragBox?.box ?? before, this.rightWall) - this.dragTotal.dx);
			const dy = Math.max(w.y - this.dragFrom.y, topWallRoom(before));
			if (this.spaceSnapshot?.kind === "lasso") {
				this.dragTotal.dx += dx;
				this.dragTotal.dy += dy;
				this.dragFrom = { x: this.dragFrom.x + dx, y: this.dragFrom.y + dy };
				if (!this.repaintQueued || this.pinchPreview) queueSelectionPreview(this);
				return;
			}
			const later = this.dragTotal.dx !== 0 || this.dragTotal.dy !== 0;
			if (dx !== 0 || dy !== 0) surfaceExtents.movingInk(path, this.dragIds, inlineInk.record(path).strokes, later);
			if (!this.moveLive(path, this.dragIds, dx, dy)) {
				const refused = (this.dragTotal.refused ??= { dx: 0, dy: 0 });
				refused.dx += dx;
				refused.dy += dy;
			}
			this.dragTotal.dx += dx;
			this.dragTotal.dy += dy;
			this.dragFrom = { x: this.dragFrom.x + dx, y: this.dragFrom.y + dy };
			let moved: BBox[] | undefined;
			if (before) {
				moved = [before, { x: before.x + dx, y: before.y + dy, width: before.width, height: before.height }];
				for (const rect of moved) this.damage.addRect(rect);
			} else {
				this.damage.addAll();
			}
			this.scheduleRepaint("partial");
			this.repaintPath(path, moved);
			this.redrawSelectionUI();
			return;
		}

		if (!this.lassoActive) return;
		const minStep = visualToNote(LASSO_MIN_STEP_PX, this.scale);
		for (const sample of samples) {
			const p = this.camera.screenToWorld(sample.x, sample.y);
			const prev = this.lassoPts[this.lassoPts.length - 1];
			if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) >= minStep) {
				this.lassoPts.push(p);
			}
		}
		this.redrawSelectionUI();
	}

	function commitLiveDrag(this: InkOverlayPlugin): void {
		const total = this.dragTotal;
		if (!total) return;
		if (diagnosticsEnabled()) {
			const t = this.spaceSnapshot?.kind === "lasso" ? this.spaceSnapshot.transform?.gesture.accepted : undefined;
			traceLasso(this, inlineInk, t ? `drag end: ${transformKind(t.scale, t.angle)} scale=${n1(t.scale * 100)}% angle=${n1((t.angle * 180) / Math.PI)}` : `drag end: move dx=${n1(total.dx)} dy=${n1(total.dy)}`);
		}
		if (dropSelectionPreview(this)) this.redrawSelectionUI();
		let { dx, dy } = total;
		let strokeIds = this.dragIds;
		const snap = this.spaceSnapshot?.kind === "lasso" ? this.endSpaceSnapshot() : null;
		this.dragFrom = null;
		this.dragTotal = null;
		this.dragBox = null;
		this.dragIds = [];
		this.dragHistoryIdentity = null;
		const path = this.filePath();
		if (snap?.transform) {
			liftTransform(this, snap, snap.transform.gesture, path, strokeIds);
			return;
		}
		if (snap) {
			this.indexDirty = true;
			this.paintedStrokeCount = snap.painted;
			const b = this.committedBacking ?? 0;
			const k = b > 0 ? this.camera.snapshot.zoom * b : 0;
			if (k > 0 && Number.isFinite(k)) {
				const shown = shownLassoOffset(total, snap.box, k, this.leftWall, this.rightWall);
				dx = shown.x / k;
				dy = shown.y / k;
			}
			if (path && strokeIds.length && inlineInk.record(path).duplicateLocked) {
				dx = 0;
				dy = 0;
			}
		} else if (total.refused) {
			dx -= total.refused.dx;
			dy -= total.refused.dy;
		}
		let images: ImageChange | undefined;
		if (path && snap?.images && (dx !== 0 || dy !== 0)) {
			images = projectImages(snap.images, dx, dy);
			if (!putImages(inlineInk, path, snap.images, strokeIds, images, this)) {
				this.scheduleRepaint();
				return;
			}
			if (strokeIds.length) {
				const carried = new Set<string>();
				for (const t of ties(inlineInk.attachments(path))) {
					if (isRide(t) && t.target.image && images.after.some(i => i.id === t.target.image))
						for (const id of t.strokeIds) carried.add(id);
				}
				strokeIds = strokeIds.filter(id => !carried.has(id));
			}
			if (!strokeIds.length) {
				inlineInk.save(path);
				this.dispatchInk(imageOp(path, images));
				this.frontierCache.invalidate(path);
			}
		}
		if (path && strokeIds.length && (dx !== 0 || dy !== 0)) {
			if (snap) {
				surfaceExtents.movingInk(path, strokeIds, inlineInk.record(path).strokes);
				this.moveLive(path, strokeIds, dx, dy);
			}
			this.retakeLineAnchors(path, strokeIds, undefined, (s) => s.bbox.y - dy);
			inlineInk.save(path);
			this.dispatchDrop(path, strokeIds, dx, dy, images);
			this.frontierCache.invalidate(path);
			if (diagnosticsEnabled()) traceLasso(this, inlineInk, `write move: ${strokeIds.length} strokes, dx=${n1(dx)} dy=${n1(dy)}, ${boxNote(snap ? { ...snap.box, x: snap.box.x + dx, y: snap.box.y + dy } : this.selectionBounds())}`);
		}
		if (snap) {
			const moved = { x: snap.box.x + dx, y: snap.box.y + dy, width: snap.box.width, height: snap.box.height };
			this.extentArmAsked = true;
			this.bandGrowthMayWait = true;
			this.damage.addRect(moved);
			this.scheduleRepaint("partial");
			if (path && (dx !== 0 || dy !== 0)) this.repaintPath(path, images?.ties || this.signatureUnread ? undefined : [snap.box, moved]);
		}
	}

	function lassoUp(this: InkOverlayPlugin, cancelled = false, ev?: PointerEvent): void {
		const pinPress = this.pinPress;
		if (pinPress) {
			this.pinPress = null;
			if (pinPress.moved && !cancelled) this.dropAttachPin(pinPress.id, draggedPinPoint(pinPress));
			else tracePinDrop(this.pinchHeld(), false, pinPress.moved ? "cancelled" : "not moved");
			this.redrawSelectionUI();
			return;
		}
		const press = this.attachPress;
		if (press) {
			this.attachPress = null;
			if (!cancelled && !press.cancelled && this.attachButtonAt(press.last, press.input)) toggleAttachHere(this);
			return;
		}
		if (this.dragTotal) {
			this.commitLiveDrag();
			this.redrawSelectionUI();
			return;
		}
		if (!this.lassoActive) {
			this.redrawSelectionUI();
			return;
		}
		this.lassoActive = false;
		const [from] = this.lassoPts, near = (p: Point2) => Math.hypot(p.x - from!.x, p.y - from!.y) <= visualToNote(TAP_MAX_MOVE_PX, this.scale);
		if (this.linkPress && !cancelled && this.lassoPts.every(near) && openNoteLink(this, this.linkPress, ev && Keymap.isModEvent(ev))) {
			this.lassoPts = [];
			this.redrawSelectionUI();
			return;
		}
		const images = pageImages(this, inlineInk).filter(i => enclosesImage(this.lassoPts, i));
		this.selection.selectByLasso(this.lassoPts, this.strokesHere(), [], () => null);
		if (images.length) this.selection.selectExactly(this.selection.strokeIds, images.map(i => i.id));
		else this.expandToAttachedGroups();
		this.lassoPts = [];
		this.redrawSelectionUI();
	}

	function spaceTextBoundary(this: InkOverlayPlugin, y:number,direction:-1|1):SpaceBoundary|null {
		if (!this.container || !this.view.dom.isConnected || !(this.scale>0)) return null;
		const origin=anchorTop(this.view,this.contentStyle?.paddingTop,this.cssScale);
		const clientY=origin+y*this.scale;
		const x=this.view.contentDOM.getBoundingClientRect().left+this.cssScale;
		const find=(screenY:number):SpaceBoundary|null=>{
			const pos=this.view.posAtCoords({x,y:screenY});
			if(pos===null)return null;
			const hit=this.view.coordsAtPos(pos,1);
			if(!hit)return null;
			let from=this.view.state.doc.lineAt(pos).from,hi=pos;
			while(from<hi){
				const mid=Math.floor((from+hi)/2),rect=this.view.coordsAtPos(mid,1);
				if(!rect)return null;
				if(rect.top<hit.top-.01*this.cssScale)from=mid+1;else hi=mid;
			}
			const line=this.view.state.doc.lineAt(from);
			const block=this.spaceTextEnd?.blocks.find(block=>line.number>=block.from&&line.number<=block.to);
			let blockFallback=false;
			if(block&&(line.number>block.from||from>line.from||block.frontmatter)){
				blockFallback=true;
				if(direction<0){if(block.frontmatter)return null;from=this.view.state.doc.line(block.from).from;}
				else if(block.to<this.view.state.doc.lines)from=this.view.state.doc.line(block.to+1).from;
				else return null;
			}else if(from>line.from&&!canSplitParagraph(line.text,from-line.from)){
				blockFallback=true;
				if(direction<0)from=line.from;
				else if(line.number<this.view.state.doc.lines)from=this.view.state.doc.line(line.number+1).from;
				else return null;
			}
			const rect=this.view.coordsAtPos(from,1);
			if(!rect)return null;
			const dom=this.view.domAtPos(from).node;
			const el=(dom.nodeType===1?dom as Element:dom.parentElement)?.closest(".cm-line");
			if(!el)return null;
			const style=this.winRef.getComputedStyle(el);
			const lh=parseFloat(style.lineHeight)*this.cssScale || this.view.defaultLineHeight;
			if(!(lh>0))return null;
			const top=el.getBoundingClientRect().top;
			const rowTop=top+Math.max(0,Math.round((rect.top-top)/lh))*lh;
			return {y:(rowTop-origin)/this.scale,from,lineHeight:lh/this.scale,blockFallback};
		};
		let boundary=find(clientY);
		if(!boundary)return null;
		if(direction>0&&boundary.y<y-1e-5) {
			boundary=find(origin+(boundary.y+boundary.lineHeight)*this.scale+Math.min(.1,this.cssScale));
		}
		if(!boundary||(boundary.y-y)*direction < -1e-5)return null;
		return boundary;
	}

	function planSpace(this: InkOverlayPlugin, y:number):SpaceBoundary|null {
		const doc=this.view.state.doc;
		if(this.spaceTextEnd?.doc!==doc){
			let pos=0;
			for(let n=doc.lines;n>0;n--){const line=doc.line(n),text=line.text.trimEnd();if(text.trim()){pos=line.from+text.length;break;}}
			this.spaceTextEnd={doc,pos,blocks:spaceProtectedBlocks(n=>doc.line(n).text,doc.lines)};
		}
		const end=this.spaceTextEnd.pos,block=placedBlockPlaces(this.view.state).at(-1)??0;
		const textBottom=Math.max(end===0?0:this.view.lineBlockAt(end).bottom,block>end?this.view.lineBlockAt(block).top:0)/this.scale;
		if(Math.max(end,block)===0||y>=textBottom){
			return {y,from:doc.length,lineHeight:this.view.defaultLineHeight/this.scale,text:false};
		}
		return nearestSpaceBoundary(y,(at,direction)=>this.spaceTextBoundary(at,direction));
	}

	function previewSpace(this: InkOverlayPlugin, plan:SpaceBoundary,known?:ReturnType<InsertSpaceRows["get"]>):NonNullable<InkOverlayPlugin["spacePreview"]> {
		const on=this.spaceTime, t0=on?performance.now():0;
		const strokes=this.strokesHere();
		const t1=on?performance.now():0;
		const rows=known??spaceRowsOf(this).get(strokes);
		const t2=on?performance.now():0;
		const prior=this.spacePreview;
		if(prior&&prior.rows===rows&&sameRowSides(rows,prior.plan.y,plan.y)&&this.spaceGroupSides(prior.plan.y,plan.y,rows)){
			if(on){on("reuse.strokes",t1-t0);on("reuse.get",t2-t1);on("reuse.groupSides",performance.now()-t2);}
			return {plan,doc:this.view.state.doc,moving:prior.moving,staying:prior.staying,rows};
		}
		const t3=on?performance.now():0;
		const groups=this.spaceGroups(plan.y,rows);
		const t4=on?performance.now():0;
		const moving=strokeIdsBelow(strokes,plan.y,rows,groups),ids=new Set(moving);
		const t5=on?performance.now():0;
		const staying=rows.filter(row=>row.top<plan.y&&row.bottom>plan.y)
			.flatMap(row=>row.ids).filter(id=>!ids.has(id));
		if(on){on("build.strokes",t1-t0);on("build.get",t2-t1);on("build.sidesMiss",t3-t2);on("build.spaceGroups",t4-t3);on("build.strokeIdsBelow",t5-t4);on("build.staying",performance.now()-t5);}
		return {plan,doc:this.view.state.doc,moving,staying,rows};
	}

	function queueSpaceFeedback(this: InkOverlayPlugin, y:number):void {
		if(!this.tail)return;
		this.spaceHoverY=y;
		if(this.spaceFeedbackRaf!=null)return;
		this.spaceFeedbackRaf=this.winRef.requestAnimationFrame(()=>{
			this.spaceFeedbackRaf=null;
			if(!this.container)return;
			if(this.spaceHoverY===null||tipMode()!=="space")return;
			if(this.spacePlan&&this.spaceLineY!==null)return;
			const rows=spaceRowsOf(this).get(this.strokesHere());
			const last=this.spaceFeedbackKey;
			const cam=this.camera.snapshot;
			const same=(k:NonNullable<typeof last>)=>k.doc===this.view.state.doc&&k.mode===this.mode&&
				k.rows===rows&&k.x===cam.x&&k.y===cam.y&&k.zoom===cam.zoom&&
				k.w===this.cssWidth&&k.h===this.cssHeight&&k.preview===this.spacePreview;
			if(last&&last.hoverY===this.spaceHoverY&&same(last))return;
			if(this.mode!=="space"){
				const plan=this.planSpace(this.spaceHoverY);
				const prior=this.spacePreview;
				if(plan&&prior&&last&&same(last)&&samePlan(plan,prior.plan)){
					last.hoverY=this.spaceHoverY;
					return;
				}
				this.spacePreview=plan?this.previewSpace(plan,rows):null;
			}
			this.redrawSelectionUI(rows);
			this.spaceFeedbackKey={hoverY:this.spaceHoverY,doc:this.view.state.doc,mode:this.mode,
				rows,x:cam.x,y:cam.y,zoom:cam.zoom,
				w:this.cssWidth,h:this.cssHeight,preview:this.spacePreview};
		});
	}

	function clearSpaceFeedback(this: InkOverlayPlugin, redraw=true):void {
		if(this.spaceFeedbackRaf!=null)this.winRef.cancelAnimationFrame(this.spaceFeedbackRaf);
		this.spaceFeedbackRaf=null;
		this.spaceFeedbackKey=null;
		this.spaceHoverY=null;
		const hadPreview=!!this.spacePreview;
		this.spacePreview=null;
		if(hadPreview&&redraw)this.redrawSelectionUI();
	}

	function spaceDown(this: InkOverlayPlugin, sample: PenSample, _ev: PointerEvent): void {
		const w = this.camera.screenToWorld(sample.x, sample.y);
		const here = this.strokesHere();
		const plan=this.planSpace(w.y);
		if(!plan){this.spacePlan=null;this.spaceLineY=null;this.clearSpaceFeedback();this.showSpaceCursor(sample);return;}
		const cut = plan.y;
		this.spacePlan={...plan,doc:this.view.state.doc};
		const path=this.filePath();
		this.spaceHistoryIdentity=path?inlineInk.captureHistoryIdentity(path):null;
		this.spacePreview=this.previewSpace(plan);
		this.spaceLineY = cut;
		this.showSpaceCursor(sample);
		this.spaceFromY = w.y;
		this.spaceTotalDy = 0;
		this.spaceIds = [...this.spacePreview.moving];
		this.spaceRows = this.spacePreview.rows;
		this.spaceSteps = [];
		this.spaceBounds = boundsOf(here, this.spaceIds);
		if (this.spaceIds.length === 0 && !this.view.state.doc.sliceString(plan.from).trim() && !placedBlockPlaces(this.view.state).some((at) => at > plan.from)) {
			new Notice(tlText("Handwriting: no content below the line"));
			this.spacePlan=null;this.spaceLineY=null;this.clearSpaceFeedback();
		}
		const pictured = this.spaceLineY !== null && this.beginSpaceSnapshot(here);
		if (!pictured || !this.repaintQueued || this.pinchPreview) this.redrawSelectionUI();
	}

	function beginSpaceSnapshot(this: InkOverlayPlugin, here: readonly InkStroke[]): boolean {
		const preview = this.spacePreview;
		if (!preview) return false;
		const ids = new Set(this.spaceIds), stayingIds = new Set(preview.staying);
		const staying: InkStroke[] = [], moving: InkStroke[] = [], amberAll: InkStroke[] = [];
		for (const s of here) {
			if (ids.has(s.id)) moving.push(s);
			else {
				staying.push(s);
				if (stayingIds.has(s.id)) amberAll.push(s);
			}
		}
		const band = this.band, path = this.filePath();
		let images: ImageGrab | undefined;
		if (path && inlineInk.images(path).length) {
			const owners = new Set<string>();
			const px = this.view.scaleY * this.fontZoom;
			for (const t of ties(inlineInk.attachments(path))) {
				if (isRide(t) || !(px > 0) || !this.lineAnchors.follow.followsText(t.id) ||
					t.target.from > this.view.state.doc.length) continue;
				if (this.view.lineBlockAt(t.target.from).top / px >= preview.plan.y) owners.add(t.image);
			}
			const before = inlineInk.images(path).filter(i => owners.has(i.id));
			if (before.length) images = { before, identity: inlineInk.captureHistoryIdentity(path) };
		}
		const box = this.spaceBounds ?? images?.before[0];
		if (!box) return false;
		this.spaceSnapshot = {
			kind: "space", images, col: 0, ids, source: here, staying, moving, box: { ...box }, painted: this.paintedStrokeCount, amberAll, amber: [],
			amberAt: { x: NaN, y: NaN, zoom: NaN, w: NaN, h: NaN, scale: NaN },
			band, left: band ? Math.max(0, this.view.scrollDOM.scrollLeft - band.left) : 0,
			canvas: null, tailCtx: null, top: 0, lo: 0, done: 0, bottom: 0, at: { x: 0, y: 0, zoom: 1 }, x: NaN, y: NaN, zoom: NaN, backing: NaN, w: 0, h: 0,
		};
		this.paintedGeneration = -1;
		this.dropExtentBuild();
		this.scheduleRepaint();
		return true;
	}

	function beginLassoSnapshot(this: InkOverlayPlugin, here: readonly InkStroke[]): boolean {
		const box = this.dragBox?.box;
		const images = grabImages(this, inlineInk);
		if (!box || (!images && this.dragIds.length === 0)) return false;
		const ids = new Set(this.dragIds);
		const staying: InkStroke[] = [], moving: InkStroke[] = [];
		for (const s of here) (ids.has(s.id) ? moving : staying).push(s);
		if (!images && moving.length === 0) return false;
		const band = this.band;
		this.spaceSnapshot = {
			kind: "lasso", images, col: 0, ids, source: here, staying, moving, box: { ...box }, painted: this.paintedStrokeCount, amberAll: [], amber: [],
			amberAt: { x: NaN, y: NaN, zoom: NaN, w: NaN, h: NaN, scale: NaN },
			band, left: band ? Math.max(0, this.view.scrollDOM.scrollLeft - band.left) : 0,
			canvas: null, tailCtx: null, top: 0, lo: 0, done: 0, bottom: 0, at: { x: 0, y: 0, zoom: 1 }, x: NaN, y: NaN, zoom: NaN, backing: NaN, w: 0, h: 0,
		};
		this.paintedGeneration = -1;
		this.dropExtentBuild();
		this.scheduleRepaint();
		return true;
	}

	function endSpaceSnapshot(this: InkOverlayPlugin): SpaceSnapshot | null {
		const snap = this.spaceSnapshot ?? null;
		if (!snap) return null;
		this.spaceSnapshot = null;
		if (snap.canvas) {
			snap.canvas.width = 0;
			snap.canvas.height = 0;
			snap.canvas = null;
		}
		snap.tailCtx = null;
		return snap;
	}

	function committedStrokes(this: InkOverlayPlugin, strokes: readonly InkStroke[]): readonly InkStroke[] {
		const snap = this.spaceSnapshot;
		if (!snap) return strokes;
		if (snap.source !== strokes) {
			snap.source = strokes;
			snap.staying = strokes.filter(s => !snap.ids.has(s.id));
		}
		return snap.staying;
	}

	function spaceAmber(this: InkOverlayPlugin, snap: SpaceSnapshot, cam: CameraState): readonly InkStroke[] {
		const at = snap.amberAt;
		if (at.x === cam.x && at.y === cam.y && at.zoom === cam.zoom && at.w === this.cssWidth && at.h === this.cssHeight && at.scale === this.cssScale)
			return snap.amber;
		at.x = cam.x; at.y = cam.y; at.zoom = cam.zoom; at.w = this.cssWidth; at.h = this.cssHeight; at.scale = this.cssScale;
		snap.amber = snap.amberAll.filter(s => this.tail.spaceStrokeOnScreen(cam, s, this.cssWidth, this.cssHeight, this.cssScale));
		return snap.amber;
	}

	function drawSpacePicture(this: InkOverlayPlugin, snap: SpaceSnapshot, cam: CameraState): void {
		const tail = this.tailCanvas, b = this.committedBacking ?? 0, k = cam.zoom * b;
		if (!tail || !(k > 0) || !Number.isFinite(k) || tail.width === 0 || tail.height === 0) return;
		const lasso = snap.kind === "lasso", drag = lasso ? this.dragTotal : null;
		const at = drag ? shownLassoOffset(drag, snap.box, k, this.leftWall, this.rightWall) : null;
		const landing = !lasso && snap.images && this.spacePlan
			? this.spaceTextChange(this.spacePlan, this.spaceTotalDy).dy : undefined;
		const shift = at ? at.y : lasso ? 0 : landing === undefined ? Math.round(this.spaceTotalDy * k) : landing * k;
		const shiftX = at ? at.x : 0;
		if (!lasso && snap.images) {
			const path = this.filePath();
			if (path && inlineInk.pathForHistoryIdentity(snap.images.identity) === path) {
				const before = snap.images.before;
				previewImages(this, inlineInk, path, cam, { before, after: before.map(i => ({ ...i, y: i.y + (landing ?? shift / k) })) });
			}
		}
		const pad = Math.ceil(4 * b / this.cssScale) + 2;
		const boxTop = Math.floor((snap.box.y - cam.y) * k) - pad, boxBottom = Math.ceil((snap.box.y + snap.box.height - cam.y) * k) + pad;
		const needTop = Math.max(boxTop, -shift), needBottom = Math.min(boxBottom, tail.height - shift);
		if (needBottom <= needTop) return;
		const boxLeft = lasso ? Math.floor((snap.box.x - cam.x) * k) - pad : 0;
		const boxRight = lasso ? Math.ceil((snap.box.x + snap.box.width - cam.x) * k) + pad : tail.width;
		const needLeft = Math.max(boxLeft, -shiftX), needRight = Math.min(boxRight, tail.width - shiftX);
		if (needRight <= needLeft) return;
		if (!snap.canvas || snap.x !== cam.x || snap.y !== cam.y || snap.zoom !== cam.zoom || snap.backing !== b || snap.w !== tail.width ||
			snap.h !== tail.height || needTop < snap.top || needBottom > snap.bottom || needLeft < snap.col || needRight > snap.col + snap.canvas.width)
			this.rasterSpacePicture(snap, cam, shift, boxTop, boxBottom, shiftX, boxLeft, boxRight);
		const pic = snap.canvas;
		if (!pic) return;
		if (needBottom > snap.done) this.rasterSpaceRows(snap, Math.max(needBottom, snap.done + SPACE_ROWS_CHUNK));
		if (needTop < snap.lo) this.rasterSpaceRows(snap, Math.min(needTop, snap.lo - SPACE_ROWS_CHUNK));
		const from = Math.max(needTop, snap.lo), to = Math.min(needBottom, snap.done);
		if (to <= from) return;
		const ctx = snap.tailCtx ??= tail.getContext("2d");
		if (!ctx) return;
		ctx.save();
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.globalAlpha = 1;
		ctx.globalCompositeOperation = "source-over";
		const fromX = lasso ? needLeft : 0, toX = lasso ? needRight : pic.width;
		ctx.drawImage(pic, fromX - snap.col, from - snap.top, toX - fromX, to - from, fromX + shiftX, from + shift, toX - fromX, to - from);
		ctx.restore();
	}

	function rasterSpacePicture(this: InkOverlayPlugin, snap: SpaceSnapshot, cam: CameraState, shift: number, boxTop: number, boxBottom: number,
		shiftX = 0, boxLeft = 0, boxRight = 0): void {
		const tail = this.tailCanvas, b = this.committedBacking ?? 0;
		const margin = snap.kind === "lasso" && snap.canvas ? tail.width : 0;
		const col = snap.kind === "lasso" ? Math.max(boxLeft, -shiftX - margin) : 0;
		const w = snap.kind === "lasso" ? Math.max(1, Math.min(boxRight, tail.width - shiftX + margin) - col) : tail.width;
		const reach = Math.max(0, this.spacePictureReach ?? 1);
		const layer = this.committedCanvas.getBoundingClientRect(), pane = this.view.scrollDOM.getBoundingClientRect();
		const perPx = layer.height > 0 ? this.committedCanvas.height / layer.height : 0;
		const paneBottom = (pane.bottom - layer.top) * perPx, paneHeight = pane.height * perPx;
		const reachRows = Number.isFinite(paneBottom) && paneHeight > 0 ? Math.max(tail.height, Math.ceil(paneBottom + reach * paneHeight)) : tail.height;
		const budget = Math.floor(Math.max(MAX_BACKING_AREA, tail.width * tail.height) / w), need = Math.max(boxTop, -shift);
		let bottom = Math.min(boxBottom, reachRows - shift), top = Math.max(boxTop, bottom - budget);
		if (top > need) { top = need; bottom = Math.min(bottom, top + budget); }
		bottom = Math.max(top, bottom);
		const pic = snap.canvas ?? (tail.cloneNode(false) as HTMLCanvasElement);
		if (pic.width !== w) pic.width = w;
		if (pic.height !== bottom - top) pic.height = bottom - top;
		const ctx = pic.getContext("2d");
		snap.canvas = ctx ? pic : null;
		snap.top = top; snap.lo = snap.done = Math.max(top, -shift); snap.bottom = bottom; snap.col = col;
		snap.x = cam.x; snap.y = cam.y; snap.zoom = cam.zoom; snap.backing = b; snap.w = tail.width; snap.h = tail.height;
		snap.at = { x: cam.x, y: cam.y, zoom: cam.zoom };
		if (!ctx) return;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.globalAlpha = 1;
		ctx.globalCompositeOperation = "source-over";
		ctx.clearRect(0, 0, pic.width, pic.height);
	}

	function rasterSpaceRows(this: InkOverlayPlugin, snap: SpaceSnapshot, to: number): void {
		const up = to < snap.lo, pic = snap.canvas, ctx = pic?.getContext("2d");
		const from = up ? Math.max(to, snap.top) : snap.done, end = up ? snap.lo : Math.min(to, snap.bottom);
		if (!pic || !ctx || end <= from) return;
		if (up) snap.lo = from; else snap.done = end;
		const b = snap.backing, at = snap.at, cssW = pic.width / b, cssH = pic.height / b;
		const rows = { x: at.x + snap.col / (at.zoom * b), y: at.y + from / (at.zoom * b), zoom: at.zoom }, rowsH = (end - from) / b;
		const shown = (s: InkStroke) => this.tail.spaceStrokeOnScreen(rows, s, cssW, rowsH, this.cssScale);
		const floor = committedFloorFor(this.committedBacking, this.dpr);
		ctx.save();
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.beginPath();
		ctx.rect(0, from - snap.top, pic.width, end - from);
		ctx.clip();
		ctx.setTransform(b, 0, 0, b, -snap.col, -snap.top);
		let wash = false;
		for (const s of snap.moving) if (s.tool === "highlighter" && shown(s)) { drawStroke(ctx, at, s, undefined, true, undefined, floor); wash = true; }
		if (wash) {
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.globalCompositeOperation = "destination-in";
			ctx.fillStyle = `rgba(0, 0, 0, ${HIGHLIGHTER_ALPHA})`;
			ctx.fillRect(0, from - snap.top, pic.width, end - from);
			ctx.globalCompositeOperation = "source-over";
			ctx.setTransform(b, 0, 0, b, -snap.col, -snap.top);
		}
		for (const s of snap.moving) if (s.tool === "pen" && shown(s)) drawStroke(ctx, at, s, undefined, true, undefined, floor);
		if (snap.kind === "space") for (const s of snap.moving) if (shown(s)) this.tail.drawSpaceStroke(at, s, SELECTION_COLOR, cssW, cssH, this.cssScale, ctx);
		ctx.restore();
	}

	function spaceMove(this: InkOverlayPlugin, samples: PenSample[]): void {
		const last = samples[samples.length - 1];
		if (!last || this.spaceLineY === null) return;
		const path = this.filePath();
		if (!path) return;
		const w = this.camera.screenToWorld(last.x, last.y);
		const dy = Math.max(w.y - this.spaceFromY, topWallRoom(this.spaceBounds));
		if (dy === 0) return;
		this.spaceTotalDy += dy;
		this.spaceFromY += dy;
		if (this.spaceLineY !== null) this.spaceLineY += dy;
		if (this.spaceBounds) this.spaceBounds.y += dy;
		if (!this.repaintQueued || this.pinchPreview) this.redrawSelectionUI();
	}

	function spaceUp(this: InkOverlayPlugin): void {
		const path = this.filePath();
		const applied = this.spaceTotalDy;
		const strokeIds = this.spaceStoreIds(this.spaceIds);
		const stored = new Set(strokeIds), textIds = this.spaceIds.filter((id) => !stored.has(id));
		const plan = this.spacePlan;
		const rows = this.spaceRows ?? null;
		const snap = this.endSpaceSnapshot();
		if (snap) {
			this.indexDirty = true;
			this.paintedStrokeCount = snap.painted;
		}
		this.spaceRows = null;
		this.spaceSteps = [];
		this.spaceHistoryIdentity = null;
		this.spaceLineY = null;
		this.spaceIds = [];
		this.spaceBounds = null;
		this.spacePlan = null;
		this.spaceTotalDy = 0;
		this.clearSpaceFeedback();
		const repaintMoved = (dy: number) => {
			this.extentArmAsked = true;
			if (snap) this.damage.addRect({ x: snap.box.x, y: snap.box.y + dy, width: snap.box.width, height: snap.box.height });
			this.scheduleRepaint("partial");
			if (snap && path && dy !== 0) this.repaintPath(path, [sweptRect(snap.box, dy)]);
		};
		if (!path || applied === 0 || !plan) {
			if (snap) repaintMoved(0);
			this.redrawSelectionUI();
			return;
		}
		const change = this.spaceTextChange(plan, applied);
		const dy = change.dy;
		if (dy === 0) {
			repaintMoved(0);
			this.redrawSelectionUI();
			return;
		}
		if (strokeIds.length) this.moveLive(path, strokeIds, 0, dy);
		const attachedBefore = inlineInk.attachments(path), held = strokeIds.length ? this.spaceHeldShift(path, strokeIds, dy) : [];
		if(strokeIds.length)inlineInk.save(path);
		if (dy > 0 && rows) {
			this.spaceRowsCache.queueShift(rows, strokeIds, [dy], textIds);
			this.winRef.requestAnimationFrame(() => this.winRef.setTimeout(() => this.spaceRowsCache.runQueued(this.strokesHere()), 0));
		}
		const op = strokeIds.length?this.stampInkIdentity({ type: "move", path, strokeIds, dx: 0, dy }):null;
		try {
			this.view.dispatch({
				changes: change.changes ?? undefined,
				effects: op?[op, ...held.map((h) => this.stampInkIdentity(h))].map((o) => inkEffect.of(o)):undefined,
				annotations: op?[inkApplied.of(true), isolateHistory.of("full")]:isolateHistory.of("full"),
			});
		} catch (err) {
			console.error("[handwriting] insert-space dispatch failed", err);
			if (strokeIds.length) {
				inlineInk.moveStrokes(path, strokeIds, 0, -dy);
				if (held.length) inlineInk.setAttachments(path, attachedBefore, true);
				inlineInk.save(path);
				this.frontierCache.invalidate(path);
			}
			new Notice(tlText("Handwriting: could not open the space, so the ink is back where it was."));
			this.scheduleRepaint();
			this.repaintPath(path);
			this.redrawSelectionUI();
			return;
		}
		repaintMoved(dy);
		this.redrawSelectionUI();
	}

	function spaceTextChange(this: InkOverlayPlugin,
		plan: (SpaceBoundary & {doc: Text}) | null,
		applied: number
	): { changes: { from: number; to: number; insert: string } | null; dy: number; lines: number } {
		const none = { changes: null, dy: 0, lines: 0 };
		if (!plan || plan.doc!==this.view.state.doc) return none;
		if(plan.text===false)return {changes:null,dy:applied,lines:0};
		const lineHeight = plan.lineHeight;
		const steps = lineSteps(applied, lineHeight);
		if (steps === 0) return none;
		const css = parseFloat(this.contentStyle?.lineHeight ?? "") * this.cssScale;
		const blank = (css > 0 ? css : this.view.defaultLineHeight) / this.scale;
		const rowHeight = blank > 0 ? blank : lineHeight;
		const pos = plan.from;
		const doc = this.view.state.doc;
		const line = doc.lineAt(pos);
		if (steps > 0) {
			return {
				changes: { from: pos, to: pos, insert: "\n".repeat(steps+(pos>line.from?1:0)) },
				dy: steps * rowHeight,
				lines: steps,
			};
		}
		if(pos!==line.from)return none;
		const blocks = placedBlockPlaces(this.view.state);
		const removable = blankLinesAbove((n) => doc.line(n).text, line.number, -steps, (n) => blocks.includes(doc.line(n).from));
		if (removable === 0) return none;
		const first = doc.line(line.number - removable);
		return {
			changes: { from: first.from, to: line.from, insert: "" },
			dy: -removable * rowHeight,
			lines: -removable,
		};
	}

	function dissolveSelection(this: InkOverlayPlugin): void {
		if (!this.selection.clear()) return;
		this.redrawSelectionUI();
		this.refreshStrip();
	}

	function queueTailShrink(this: InkOverlayPlugin): void {
		if (this.tailShrinkQueued) return;
		this.tailShrinkQueued = true;
		this.winRef.requestAnimationFrame(() => this.winRef.setTimeout(() => this.shrinkTailNow(), 0));
	}

	function shrinkTailNow(this: InkOverlayPlugin): void {
		this.tailShrinkQueued = false;
		if (!this.tail || !this.container || this.builder) return;
		if (this.spaceSnapshot?.kind === "lasso") return;
		const preview = this.spacePreview;
		if ((this.lassoActive && this.lassoPts.length > 1) || (preview !== null && preview.doc === this.view.state.doc) ||
			this.selectionBounds() !== null || this.tail.inlineGrid?.mode !== "full") return;
		this.tail.prepareLive(null, null);
	}

	function spaceDrawItems(this: InkOverlayPlugin, preview:NonNullable<InkOverlayPlugin["spacePreview"]>,cam:CameraState):{stroke:InkStroke;color:string}[] {
		const l=this.spaceDrawList;
		if(!this.spacePlan&&l&&l.moving===preview.moving&&l.staying===preview.staying&&l.rows===preview.rows&&l.x===cam.x&&l.y===cam.y&&
			l.zoom===cam.zoom&&l.w===this.cssWidth&&l.h===this.cssHeight&&l.scale===this.cssScale)return l.items;
		return this.buildSpaceDrawItems(preview,cam);
	}

	function buildSpaceDrawItems(this: InkOverlayPlugin, preview:NonNullable<InkOverlayPlugin["spacePreview"]>,cam:CameraState):{stroke:InkStroke;color:string}[] {
		const moving=new Set(preview.moving),staying=new Set(preview.staying),items:{stroke:InkStroke;color:string}[]=[];
		for(const stroke of this.strokesHere()){
			const moves=moving.has(stroke.id);
			if((moves||staying.has(stroke.id))&&this.tail.spaceStrokeOnScreen(cam,stroke,this.cssWidth,this.cssHeight,this.cssScale))
				items.push({stroke,color:moves?SELECTION_COLOR:STAYING_COLOR});
		}
		this.spaceDrawList={moving:preview.moving,staying:preview.staying,rows:preview.rows,x:cam.x,y:cam.y,zoom:cam.zoom,
			w:this.cssWidth,h:this.cssHeight,scale:this.cssScale,items};
		return items;
	}

	function redrawSelectionUI(this: InkOverlayPlugin, rows?: ReturnType<InsertSpaceRows["get"]>): void {
		dropSelectionPreview(this);
		if (!this.tail) return;
		const on=this.spaceTime, t0=on?performance.now():0;
		if(this.spacePreview&&!this.spacePlan&&(rows??this.spaceRowsCache.get(this.strokesHere()))!==this.spacePreview.rows)this.spacePreview=null;
		const tr=on?performance.now():0;
		if(on)on("sel.rows",tr-t0);
		const preview=this.spacePreview;
		const bounds = this.selectionBounds();
		if (diagnosticsEnabled()) traceSelectionChange(this, inlineInk, bounds);
		const head = this.builder ? this.activeWet.head() : undefined;
		const path = this.filePath();
		const block = blockLassoChrome(this);
		const fullUI = (this.lassoActive && this.lassoPts.length > 1) ||
			(preview !== null && preview.doc === this.view.state.doc) || bounds !== null || block !== null;
		let attach = NO_CHROME;
		if (path && fullUI) attach = attachChromeOf(this, inlineInk.attachments(path), inlineInk.strokes(path), inlineInk.generation(path));
		else if (path) syncWithoutChrome(this, inlineInk.attachments(path), inlineInk.strokes(path), inlineInk.generation(path));
		const keepFull = fullUI || this.spaceSnapshot?.kind === "lasso";
		const tp=on?performance.now():0;
		if (keepFull) this.tail.restoreFullSurface();
		const tq=on?performance.now():0;
		this.tail.clearAll(this.cssWidth, this.cssHeight);
		this.dressTail(this.builder !== null && this.activeWet === this.highlightWet);
		if(on){on("sel.bounds",tp-tr);on("sel.restore",tq-tp);on("sel.clear",performance.now()-tq);}
		const tl=on?performance.now():0;
		const cam = this.camera.snapshot;
		if (!keepFull && !head && this.tail.inlineGrid?.mode === "full") this.queueTailShrink();
		else if (!keepFull) this.tail.prepareLive(head ? {
			cam, style: this.activeStyle, from: head.from, to: head.to,
			pressure: head.pressure,
			hwWorld: this.activeWet.liveHalfWidth(this.activeStyle, head.pressure),
		} : null, null);
		if (this.lassoActive && this.lassoPts.length > 1) {
			this.tail.drawLasso(cam, this.lassoPts, SELECTION_COLOR);
		}
		if (block?.loop) this.tail.drawLasso(block.cam, block.loop, SELECTION_COLOR);
		if (block?.box) this.tail.drawSelectionBox(block.cam, block.box, SELECTION_COLOR, true, block.step);
		if(on)on("sel.live",performance.now()-tl);
		if (preview && preview.doc===this.view.state.doc) {
			const snap=this.spaceSnapshot;
			const ta=on?performance.now():0;
			if(snap){
				this.drawSpacePicture(snap,cam);
				const tb=on?performance.now():0, amber=this.spaceAmber(snap,cam), tc=on?performance.now():0;
				for(const stroke of amber)
					this.tail.drawSpaceStroke(cam,stroke,STAYING_COLOR,this.cssWidth,this.cssHeight,this.cssScale);
				if(on){on("sel.picture",tb-ta);on("sel.lists",tc-tb);on("sel.drawn",performance.now()-tc);}
			}else{
				const items=this.spaceDrawItems(preview,cam), tc=on?performance.now():0;
				for(const {stroke,color} of items)
					this.tail.drawSpaceStroke(cam,stroke,color,this.cssWidth,this.cssHeight,this.cssScale);
				if(on){on("sel.lists",tc-ta);on("sel.drawn",performance.now()-tc);}
			}
			this.tail.drawSpaceDivider(cam,preview.plan.y,SELECTION_COLOR,this.cssWidth);
			const band=this.band,left=snap&&snap.band===band?snap.left:band?Math.max(0,this.view.scrollDOM.scrollLeft-band.left):0;
			const label=preview.plan.blockFallback?tlText("Block boundary"):preview.plan.text===false?tlText("Ink gap"):tlText("Text boundary");
			this.tail.drawSpaceLabel(cam,preview.plan.y,label+(preview.moving.length?tlText(" · blue ink moves"):"")+(preview.staying.length?tlText(" · amber ink stays"):""),SELECTION_COLOR,this.cssScale,false,left);
			if(this.spacePlan && this.spaceLineY!==null){
				const {dy,lines}=this.spaceTextChange(this.spacePlan,this.spaceTotalDy);
				const landing=this.spacePlan.y+dy;
				const gap=this.spacePlan.text===false?tlText("{dy} gap", { dy: Math.round(dy*10)/10 }):Math.abs(lines)===1?tlText("{lines} line", { lines }):tlText("{lines} lines", { lines });
				this.tail.drawSpaceLabel(cam,landing,tlText("Release: {gap}", { gap }),SELECTION_COLOR,this.cssScale,true,left);
			}
		}
		const th=on?performance.now():0;
		const held = this.spaceSnapshot;
		if (held && held.kind === "lasso") {
			if (path && held.images && this.dragTotal) {
				const k = cam.zoom * (this.committedBacking ?? 0);
				const at = k > 0 ? shownLassoOffset(this.dragTotal, held.box, k, this.leftWall, this.rightWall) : null;
				const dx = at ? at.x / k : this.dragTotal.dx, dy = at ? at.y / k : this.dragTotal.dy;
				previewImages(this, inlineInk, path, cam, projectImages(held.images, dx, dy, held.transform?.gesture.accepted), held.images);
			}
			if (held.moving.length) {
				if (held.transform) drawTransformPicture(this, held, held.transform, cam);
				else this.drawSpacePicture(held, cam);
			}
		}
		const frame = bounds ? this.selectionFrame() : null;
		if (frame) this.tail.drawSelectionBox(cam, frame.box, SELECTION_COLOR, !this.lassoActive && (this.selection.imageIds.length > 0 || handlesShown(selectedKinds(this))), frame.step);
		if (bounds && path && this.attachButtonShownHere()) {
			const c = overlayColours(this), list = inlineInk.attachments(path), chips = selectionChips(this, list);
			const attached = attachButtonAttached(chips), id = chips.groupIds[0];
			const noteLink = attached && id !== undefined && this.lineAnchors.follow.followsText(id) && list.some((a) => a.id === id && targetsNote(a));
			this.tail.drawAttachButton(cam, bounds, attached, { attached: SELECTION_COLOR, loose: c.muted, background: c.background }, noteLink);
			rewordAttachTip(this, attached);
		} else {
			this.attachHoverOff();
		}
		const dragged = this.pinPress?.moved ? this.pinPress : null;
		if (fullUI) paintAttachChrome(this, this.tail, cam, dragged && attach.pins ? { ...attach, pins: undefined } : attach, SELECTION_COLOR, this.cssScale);
		if (fullUI && dragged) {
			const c = overlayColours(this);
			this.tail.drawAttachPin(cam, draggedPinPoint(dragged), SELECTION_COLOR, c.background, this.cssScale);
		}
		if(on)on("sel.box",performance.now()-th);
		if (head) {
			const stripEnd = washedStripEnd(this);
			const hw = this.activeWet.liveHalfWidth(this.activeStyle, head.pressure);
			if (stripEnd) this.tail.drawHeadOutside(cam, this.activeStyle, head.from, head.to, head.pressure, hw, stripEnd);
			else this.tail.drawHead(cam, this.activeStyle, head.from, head.to, head.pressure, hw);
		}
	}

	function rollbackSpaceMove(this: InkOverlayPlugin):void {
		const snap=this.endSpaceSnapshot();
		this.spaceHistoryIdentity=null;
		this.spaceTotalDy=0;
		if(snap?.kind==="lasso")this.dragTotal=null;
		if(snap)this.scheduleRepaint();
	}

	function selectedKinds(overlay: InkOverlayPlugin): { strokes: number; boxes: number; images: number } {
		const sel = overlay.selection, boxes = sel.boxIds.length, images = sel.imageIds.length;
		return { strokes: sel.size - boxes - images, boxes, images };
	}

	function correctionOf(overlay: InkOverlayPlugin, s: InkStroke): { dx: number; dy: number } {
		const anchors = overlay.lineAnchors, g = anchors.follow.offsetOf(s.id);
		if (g === undefined) return { dx: 0, dy: anchors.dyOf(s) };
		return g ? { dx: g.dx, dy: g.dy } : { dx: 0, dy: 0 };
	}

	function liftTransform(overlay: InkOverlayPlugin, snap: SpaceSnapshot, g: TransformGesture, path: string | null, ids: readonly string[]): void {
		const t = g.accepted, changed = t.scale !== 1 || t.angle !== 0;
		const after = changed ? transformedBox(g.box, t) : g.box;
		overlay.indexDirty = true;
		overlay.paintedStrokeCount = snap.painted;
		let images: ImageChange | undefined;
		if (path && snap.images && changed) {
			images = projectImages(snap.images, 0, 0, t);
			if (!putImages(inlineInk, path, snap.images, ids, images, overlay, true)) {
				overlay.scheduleRepaint();
				return;
			}
			if (!ids.length) {
				inlineInk.save(path);
				overlay.dispatchInk(imageOp(path, images));
				overlay.frontierCache.invalidate(path);
			}
		}
		if (path && ids.length && changed) {
			const corr = new Map<string, { dx: number; dy: number }>();
			const at = (s: InkStroke) => corr.get(s.id) ?? corr.set(s.id, correctionOf(overlay, s)).get(s.id)!;
			const edits = transformEdits(inlineInk.strokes(path), ids, t, (s) => at(s).dy, (s) => at(s).dx);
			if (edits.strokeIds.length > 0) {
				surfaceExtents.movingInk(path, edits.strokeIds, inlineInk.record(path).strokes);
				inlineInk.rewriteStrokes(path, edits.strokeIds.map((id, i) => ({ id, shape: edits.after[i]! })));
				overlay.retakeLineAnchors(path, edits.strokeIds, undefined, (_, i) => edits.before[i]!.bbox.y);
				inlineInk.save(path);
				dispatchTransform(overlay, path, edits, t, corr, images);
				overlay.frontierCache.invalidate(path);
				for (const p of instances) if (p !== overlay && p.filePath() === path) p.indexDirty = true;
				if (diagnosticsEnabled()) traceLasso(overlay, inlineInk, `write ${transformKind(t.scale, t.angle)}: ${edits.strokeIds.length} strokes, scale=${n1(t.scale * 100)}% angle=${n1((t.angle * 180) / Math.PI)}, ${boxNote(after)}`);
			}
		}
		overlay.extentArmAsked = true;
		overlay.bandGrowthMayWait = true;
		overlay.damage.addRect(g.box);
		overlay.damage.addRect(after);
		overlay.scheduleRepaint("partial");
		if (path && changed) overlay.repaintPath(path, images?.ties || overlay.signatureUnread ? undefined : [g.box, after]);
	}

	function dispatchTransform(overlay: InkOverlayPlugin, path: string, edits: TransformEdits, t: TransformParams,
		corr: ReadonlyMap<string, { dx: number; dy: number }>, images?: ImageChange): void {
		const op: InkOp = { type: "transform", path, ...(images && { images }), strokeIds: edits.strokeIds as string[], before: [...edits.before], after: [...edits.after] };
		const moved = new Set(edits.strokeIds), list = inlineInk.attachments(path), steps: InkOp[] = [op];
		let next = list;
		for (const a of list) {
			if (isOpaqueAttachment(a) || !moved.has(a.probe.id)) continue;
			const c = corr.get(a.probe.id) ?? { dx: 0, dy: 0 }, p = transformStorePoint(a.probe, t, c.dy, c.dx);
			const { list: l, step } = attachGroup(next, { ...a, probe: { ...a.probe, x: p.x, y: p.y } });
			if (!step) continue;
			next = l;
			steps.push({ ...step, path });
		}
		if (next !== list) inlineInk.setAttachments(path, next, true);
		if (steps.length === 1) {
			overlay.dispatchInk(op);
			return;
		}
		try {
			overlay.view.dispatch({
				effects: steps.map((o) => inkEffect.of(overlay.stampInkIdentity(o))),
				annotations: [inkApplied.of(true), isolateHistory.of("full")],
			});
		} catch (err) {
			console.error("[handwriting] ink history dispatch failed", err);
		}
	}

	function drawTransformPicture(overlay: InkOverlayPlugin, snap: SpaceSnapshot, turning: NonNullable<SpaceSnapshot["transform"]>,
		cam: CameraState): void {
		const tail = overlay.tailCanvas, b = overlay.committedBacking ?? 0, k = cam.zoom * b;
		if (!tail || !(k > 0) || !Number.isFinite(k) || tail.width === 0 || tail.height === 0) return;
		const s = turning.gesture.accepted.scale;
		if (!snap.canvas || snap.x !== cam.x || snap.y !== cam.y || snap.zoom !== cam.zoom || snap.backing !== b || snap.w !== tail.width ||
			snap.h !== tail.height || (b < overlay.dpr && snap.floorScale !== s)) rasterTransformPicture(overlay, tail, snap, turning, cam, b);
		const pic = snap.canvas;
		if (!pic) return;
		const ctx = snap.tailCtx ??= tail.getContext("2d");
		if (!ctx) return;
		const m = pictureMatrix(turning.gesture.accepted, snap.at, k), r = turning.r;
		ctx.save();
		ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
		ctx.globalAlpha = 1;
		ctx.globalCompositeOperation = "source-over";
		ctx.drawImage(pic, snap.col, snap.top, pic.width / r, pic.height / r);
		ctx.restore();
	}

	function rasterTransformPicture(overlay: InkOverlayPlugin, tail: HTMLCanvasElement, snap: SpaceSnapshot,
		turning: NonNullable<SpaceSnapshot["transform"]>, cam: CameraState, b: number): void {
		const k = cam.zoom * b, box = snap.box;
		const pad = Math.ceil(4 * b / overlay.cssScale) + 2;
		const left = Math.floor((box.x - cam.x) * k) - pad, top = Math.floor((box.y - cam.y) * k) - pad;
		const w = Math.ceil((box.x + box.width - cam.x) * k) + pad - left, h = Math.ceil((box.y + box.height - cam.y) * k) + pad - top;
		const r = Math.min(1, Math.sqrt(MAX_BACKING_AREA / Math.max(1, w * h)));
		const pic = snap.canvas ?? (tail.cloneNode(false) as HTMLCanvasElement);
		const pw = Math.max(1, Math.ceil(w * r)), ph = Math.max(1, Math.ceil(h * r));
		if (pic.width !== pw) pic.width = pw;
		if (pic.height !== ph) pic.height = ph;
		const ctx = pic.getContext("2d");
		snap.canvas = ctx ? pic : null;
		snap.col = left; snap.top = snap.lo = top; snap.done = snap.bottom = top + h;
		snap.x = cam.x; snap.y = cam.y; snap.zoom = cam.zoom; snap.backing = b; snap.w = tail.width; snap.h = tail.height;
		snap.at = { x: cam.x, y: cam.y, zoom: cam.zoom };
		turning.r = r;
		const s = turning.gesture.accepted.scale;
		snap.floorScale = s;
		if (!ctx) return;
		const committed = committedFloorFor(overlay.committedBacking, overlay.dpr);
		const floor = committed && s > 0 && Number.isFinite(s) ? { backing: committed.backing * s, dpr: committed.dpr * s } : committed;
		ctx.save();
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.globalAlpha = 1;
		ctx.globalCompositeOperation = "source-over";
		ctx.clearRect(0, 0, pw, ph);
		ctx.setTransform(b * r, 0, 0, b * r, -left * r, -top * r);
		let wash = false;
		for (const s of snap.moving) if (s.tool === "highlighter") { drawStroke(ctx, snap.at, s, undefined, true, undefined, floor); wash = true; }
		if (wash) {
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.globalCompositeOperation = "destination-in";
			ctx.fillStyle = `rgba(0, 0, 0, ${HIGHLIGHTER_ALPHA})`;
			ctx.fillRect(0, 0, pw, ph);
			ctx.globalCompositeOperation = "source-over";
			ctx.setTransform(b * r, 0, 0, b * r, -left * r, -top * r);
		}
		for (const s of snap.moving) if (s.tool === "pen") drawStroke(ctx, snap.at, s, undefined, true, undefined, floor);
		ctx.restore();
	}

export function installLassoSpace(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		pruneSelectionOnInkChange,
		strokesHere,
		selectionBounds,
		selectionFrame,
		lassoDown,
		lassoMove,
		transformHandleAt,
		attachButtonShownHere,
		attachButtonAt,
		attachPinAt,
		selectionContactAt,
		selectionTouchClaim,
		attachHover,
		attachHoverOff,
		commitLiveDrag,
		lassoUp,
		spaceTextBoundary,
		planSpace,
		previewSpace,
		queueSpaceFeedback,
		clearSpaceFeedback,
		spaceDown,
		spaceMove,
		spaceUp,
		spaceTextChange,
		dissolveSelection,
		queueTailShrink,
		shrinkTailNow,
		spaceDrawItems,
		buildSpaceDrawItems,
		redrawSelectionUI,
		rollbackSpaceMove,
		committedStrokes,
		beginSpaceSnapshot,
		beginLassoSnapshot,
		endSpaceSnapshot,
		spaceAmber,
		drawSpacePicture,
		rasterSpacePicture,
		rasterSpaceRows,
	});
}
