import { PageData } from "../model/PageData";
import { isOpaqueAttachment } from "../inline/InkAttachments";

export function mergePages(disk: PageData, mine: PageData): PageData {
	const strokes = keepMissing(disk.strokes, mine.strokes);
	const textBoxes = keepMissing(disk.textBoxes, mine.textBoxes);
	const images = keepMissing(disk.images, mine.images);
	const held = new Set([...mine.strokes, ...strokes].map((s) => s.id));
	const grouped = new Set((mine.attachments ?? []).flatMap((a) => (isOpaqueAttachment(a) ? [] : a.strokeIds)));
	const attachments = keepMissing(disk.attachments ?? [], mine.attachments ?? []).filter((a) => isOpaqueAttachment(a) || a.strokeIds.every((id) => held.has(id) && !grouped.has(id)));
	if (strokes.length === 0 && textBoxes.length === 0 && images.length === 0 && attachments.length === 0) {
		return mine;
	}
	return {
		...mine,
		strokes: [...mine.strokes, ...strokes],
		textBoxes: [...mine.textBoxes, ...textBoxes],
		images: [...mine.images, ...images],
		...(attachments.length ? { attachments: [...(mine.attachments ?? []), ...attachments] } : {}),
		unknownTop: { ...disk.unknownTop, ...mine.unknownTop },
		unknownByObject: { ...disk.unknownByObject, ...mine.unknownByObject },
	};
}

function keepMissing<T extends { id: string }>(theirs: readonly T[], ours: readonly T[]): T[] {
	if (theirs.length === 0) return [];
	const have = new Set(ours.map((o) => o.id));
	return theirs.filter((t) => !have.has(t.id));
}
