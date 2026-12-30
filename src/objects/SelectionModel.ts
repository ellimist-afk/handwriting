import { BBox, InkStroke } from "../ink/Stroke";
import { Point2 } from "../ink/Smoothing";
import { ImageData, TextBoxData } from "../model/PageData";
import { polygonBounds, rectInLasso, strokeInLasso, unionBounds } from "./Selection";

export type RectProvider = (id: string) => BBox | null;

export class SelectionModel {
	private strokes = new Set<string>();
	revision = 0;
	private boxes = new Set<string>();
	private images = new Set<string>();

	get strokeIds(): string[] {
		return [...this.strokes];
	}

	get boxIds(): string[] {
		return [...this.boxes];
	}

	get imageIds(): string[] {
		return [...this.images];
	}

	get size(): number {
		return this.strokes.size + this.boxes.size + this.images.size;
	}

	get isEmpty(): boolean {
		return this.size === 0;
	}

	hasStroke(id: string): boolean {
		return this.strokes.has(id);
	}

	hasBox(id: string): boolean {
		return this.boxes.has(id);
	}

	hasImage(id: string): boolean {
		return this.images.has(id);
	}

	clear(): boolean {
		if (this.isEmpty) return false;
		this.revision++;
		this.strokes.clear();
		this.boxes.clear();
		this.images.clear();
		return true;
	}

	selectByLasso(
		polygon: readonly Point2[],
		allStrokes: readonly InkStroke[],
		allBoxes: readonly TextBoxData[],
		rectOf: RectProvider,
		allImages: readonly ImageData[] = [],
		imageRectOf: RectProvider = () => null
	): void {
		this.revision++;
		this.strokes.clear();
		this.boxes.clear();
		this.images.clear();
		if (polygon.length < 3) return;
		const bounds = polygonBounds(polygon);
		for (const stroke of allStrokes) {
			if (strokeInLasso(stroke, polygon, bounds)) this.strokes.add(stroke.id);
		}
		for (const box of allBoxes) {
			const rect = rectOf(box.id);
			if (rect && rectInLasso(rect, polygon, bounds)) this.boxes.add(box.id);
		}
		for (const image of allImages) {
			const rect = imageRectOf(image.id);
			if (rect && rectInLasso(rect, polygon, bounds)) this.images.add(image.id);
		}
	}

	selectExactly(strokeIds: readonly string[], imageIds: readonly string[] = []): void {
		this.revision++;
		this.strokes = new Set(strokeIds);
		this.boxes.clear();
		this.images = new Set(imageIds);
	}

	bounds(
		allStrokes: readonly InkStroke[],
		rectOf: RectProvider,
		imageRectOf: RectProvider = () => null
	): BBox | null {
		const boxes: BBox[] = [];
		if (this.strokes.size > 0) {
			for (const stroke of allStrokes) {
				if (this.strokes.has(stroke.id)) boxes.push(stroke.bbox);
			}
		}
		for (const id of this.boxes) {
			const r = rectOf(id);
			if (r) boxes.push(r);
		}
		for (const id of this.images) {
			const r = imageRectOf(id);
			if (r) boxes.push(r);
		}
		return unionBounds(boxes);
	}

	prune(
		liveStrokeIds: Set<string>,
		liveBoxIds: Set<string>,
		liveImageIds: Set<string> = new Set()
	): void {
		this.revision++;
		for (const id of [...this.strokes]) {
			if (!liveStrokeIds.has(id)) this.strokes.delete(id);
		}
		for (const id of [...this.boxes]) {
			if (!liveBoxIds.has(id)) this.boxes.delete(id);
		}
		for (const id of [...this.images]) {
			if (!liveImageIds.has(id)) this.images.delete(id);
		}
	}
}
