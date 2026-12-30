import type { ImageData } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";
import { shiftedStroke, type LineSignature } from "../inline/LineAnchor";
import { imageCorrections, pictureRuns, type KeptRun, type LineSpans } from "../inline/EmbedInkLines";
import { isOpaqueAttachment, type AttachmentData } from "../inline/InkAttachments";
import { orderedImages } from "./NoteImage";
import { isRide, pinsOf, shownImages, still, tie, type Ride } from "./NoteImageFollow";

function riders(records: readonly AttachmentData[]) {
	const rides = new Map<string, Ride>();
	for (const a of records) {
		const t = tie(a);
		if (t && isRide(t)) for (const id of t.strokeIds) rides.set(id, t);
	}
	return rides;
}

function move(s: InkStroke, dy: number, dx = 0) {
	return dy || dx ? shiftedStroke(s, dy, dx) : s;
}

export function storedRides(strokes: readonly InkStroke[], records: readonly AttachmentData[]) {
	const rides = riders(records);
	if (!rides.size) return strokes;
	return strokes.map(s => {
		const d = rides.get(s.id)?.shown;
		return d ? move(s, d.dy, d.dx) : s;
	});
}

function keptMoves(records: readonly AttachmentData[], rides: ReadonlyMap<string, Ride>) {
	const kept = new Map<string, number>();
	for (const a of records) if (!isOpaqueAttachment(a)) {
		for (const id of a.strokeIds) kept.set(id, a.shown?.dy ?? 0);
	}
	for (const [id, ride] of rides) kept.set(id, ride.shown?.dy ?? 0);
	return kept;
}

export function imageRuns(
	images: readonly ImageData[], strokes: readonly InkStroke[], records: readonly AttachmentData[],
	spans: LineSpans, zoom: number, sig: LineSignature | null
): KeptRun[] {
	return images.length ? pictureRuns(strokes, spans, zoom, sig, shownImages(images, records), keptMoves(records, riders(records)), records) : [];
}

export function projectImages(
	images: readonly ImageData[], strokes: readonly InkStroke[], placed: readonly InkStroke[],
	records: readonly AttachmentData[], spans: LineSpans | null, zoom: number, live: LineSignature | null
) {
	const rides = riders(records);
	if (!images.length && !rides.size) return { images, strokes: placed };
	const positions = orderedImages(shownImages(images, records));
	const shifts = imageCorrections(strokes, spans, zoom, live, records, positions, pinsOf(records), keptMoves(records, rides));
	const projected = positions.map(i => {
		const dy = shifts.get(i.id);
		return dy ? { ...i, y: i.y + dy } : i;
	});
	const drawn = strokes.map((s, k) => {
		const ride = rides.get(s.id);
		if (ride) {
			const d = ride.shown ?? still;
			return move(s, d.dy + (ride.target.image ? shifts.get(ride.target.image) ?? 0 : 0), d.dx);
		}
		return placed[k]!;
	});
	return { images: projected, strokes: drawn };
}

export function imageBounds(box: { x: number; y: number; w: number; h: number }, images: readonly ImageData[], zoom = 1) {
	if (!images.length) return box;
	let { x, y } = box, right = x + box.w, bottom = y + box.h;
	for (const i of images) {
		x = Math.min(x, Math.floor(i.x * zoom));
		y = Math.min(y, Math.floor(i.y * zoom));
		right = Math.max(right, Math.ceil((i.x + i.width) * zoom));
		bottom = Math.max(bottom, Math.ceil((i.y + i.height) * zoom));
	}
	return { x, y, w: right - x, h: bottom - y };
}
