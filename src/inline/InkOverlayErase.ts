import { eraserRect, splitStrokeByCircle, strokesHitByCircle } from "../ink/Eraser";
import { BBox, InkStroke, newStrokeId } from "../ink/Stroke";
import { PenSample } from "../input/PointerRouter";
import { visualToNote } from "./ZoomScale";
import { installMethods } from "./InstallMethods";
import { boxHolds, sharedBox } from "./InkOverlayExtent";
import { inlineEraserRadiusPx, inlineInk, type InkOverlayPlugin } from "./InkOverlay";

declare module "./InkOverlay" {
	interface InkOverlayPlugin {
		eraseCandidates(w: { x: number; y: number }, r: number): readonly InkStroke[];
		eraseAt(sample: PenSample): void;
	}
}

	function eraseCandidates(this: InkOverlayPlugin, w: { x: number; y: number }, r: number): readonly InkStroke[] {
		if (this.indexDirty) {
			const path = this.filePath();
			const list = path ? this.noteStrokes(path) : [], order = this.lineAnchors.storeOrder(list);
			this.strokeIndex.rebuild(list, order?.depths, order?.pending);
			this.indexDirty = false;
		}
		return this.strokeIndex.query(eraserRect(w.x, w.y, r));
	}

	function eraseAt(this: InkOverlayPlugin, sample: PenSample): void {
		const path = this.filePath();
		if (!path) return;
		const w = this.camera.screenToWorld(sample.x, sample.y);
		const r = visualToNote(inlineEraserRadiusPx, this.scale);
		const candidates = this.eraseCandidates(w, r);
		let hits = strokesHitByCircle(candidates, w.x, w.y, r);
		if (hits.length === 0) return;
		const part = this.inkShown;
		if (part) {
			const { x, y, zoom } = this.camera.snapshot;
			const ring = sharedBox(eraserRect(w.x, w.y, r), { x, y, width: this.cssWidth / zoom, height: this.cssHeight / zoom });
			if (!boxHolds(part.box, ring, 1 / (zoom * (this.committedBacking || 1)))) {
				for (const s of candidates) if (part.cut.has(s.id) && hits.includes(s.id)) this.damage.addRect(s.bbox);
				hits = hits.filter((id) => !part.cut.has(id));
			}
			if (this.standIn) this.standIn.look = NaN;
			else this.damage.addAll();
			if (hits.length === 0) {
				this.scheduleRepaint("partial");
				return;
			}
		}
		const shown = new Map(candidates.map((s) => [s.id, s] as const));
		const indexes = this.currentIndexes(path);
		const changed: BBox[] = [];
		if (this.eraseWhole) {
			for (const { stroke, index } of inlineInk.takeLive(path, hits)) {
				const seen = shown.get(stroke.id) ?? stroke;
				if (!this.erasePieces.delete(stroke.id)) {
					this.erased.push({ stroke, index });
				}
				this.damage.addRect(seen.bbox);
				changed.push(seen.bbox);
				for (const idx of indexes) idx.remove(seen);
			}
			this.scheduleRepaint("partial");
			this.repaintPath(path, changed);
			return;
		}
		const back: Array<{ index: number; pieces: InkStroke[]; parent: string; fresh?: boolean }> = [];
		const placed: Array<{ piece: InkStroke; seen: InkStroke }> = [];
		for (const { stroke, index } of inlineInk.takeLive(path, hits)) {
			const seen = shown.get(stroke.id) ?? stroke;
			this.damage.addRect(seen.bbox);
			changed.push(seen.bbox);
			for (const idx of indexes) idx.remove(seen);
			const pieces = splitStrokeByCircle(stroke, w.x - (seen.bbox.x - stroke.bbox.x), w.y - (seen.bbox.y - stroke.bbox.y), r, newStrokeId);
			if (pieces.length === 1 && pieces[0] === stroke) {
				back.push({ index, pieces: [stroke], parent: stroke.id });
				for (const idx of indexes) idx.insertLike(seen, seen);
				continue;
			}
			if (part?.cut.has(stroke.id)) for (const piece of pieces) part.cut.add(piece.id);
			const fresh = this.erasePieces.delete(stroke.id);
			if (!fresh) {
				this.erased.push({ stroke, index });
			}
			back.push({ index, pieces, parent: stroke.id, fresh });
			for (const piece of pieces) this.erasePieces.add(piece.id);
			for (const piece of pieces) this.lineAnchors.inherit(piece, stroke);
			for (const piece of pieces) placed.push({ piece, seen });
		}
		inlineInk.reinsertLive(path, back);
		if (placed.length > 0) this.lineAnchors.follow.setList(inlineInk.attachments(path));
		for (const idx of indexes) for (const { piece, seen } of placed) idx.insertLike(this.lineAnchors.shownOf(piece), seen);
		this.scheduleRepaint("partial");
		this.repaintPath(path, changed);
	}

export function installErase(proto: InkOverlayPlugin): void {
	installMethods(proto, {
		eraseCandidates,
		eraseAt,
	});
}
