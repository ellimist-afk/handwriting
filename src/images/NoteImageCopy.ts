import { editorInfoField, Notice } from "obsidian";
import { tl } from "../i18n/tl";
import { inkClipboardMarker } from "../inline/InkClipboard";
import type { InkOverlayPlugin } from "../inline/InkOverlay";
import type { InlineInkStore, NoteRecord } from "../inline/InlineInkStore";
import type { PageStore } from "../persistence/PageStore";
import { orderedImages } from "./NoteImage";
import { canvasFile } from "./NoteImageDecode";
import { imageStore, readImageBytes } from "./NoteImageFiles";
import { noteWriting } from "./NoteImageInput";
import { pageImages } from "./NoteImageSelection";
import { pendingBytes } from "./NoteImageStore";

type Size = { width: number; height: number };

export type CopiedPicture = { dots: Size; print: Uint8ClampedArray | null; shown: Size };
let last: CopiedPicture | null = null;

export function lastCopied(): CopiedPicture | null {
	return last;
}

const PRINT = 32, SAME = 4;

function printOf(picture: CanvasImageSource): Uint8ClampedArray | null {
	try {
		const ctx = Object.assign(createEl("canvas"), { width: PRINT, height: PRINT }).getContext("2d", { willReadFrequently: true });
		if (!ctx) return null;
		ctx.imageSmoothingQuality = "medium";
		ctx.drawImage(picture, 0, 0, PRINT, PRINT);
		const { data } = ctx.getImageData(0, 0, PRINT, PRINT);
		return data.map((v, i) => (i % 4 === 3 ? v : v * data[i | 3]! / 255));
	} catch {
		return null;
	}
}

export function isCopied(picture: ImageBitmap, { dots, print }: CopiedPicture): boolean {
	if (!print || picture.width !== dots.width || picture.height !== dots.height) return false;
	return !!printOf(picture)?.every((v, i) => Math.abs(v - print[i]!) <= SAME);
}

type Copy = { picture: Promise<(CopiedPicture & { file: File }) | null>; ink: string | null; left: boolean };
let underWay: Copy | null = null;
const newest = (copy: Copy) => underWay === copy && inkClipboardMarker() === copy.ink;

const COPY_MS = 10_000;

export function pictureOnItsWay(): Copy["picture"] | null {
	return underWay && !underWay.left && newest(underWay) ? underWay.picture : null;
}

export function dropCopy(): void {
	underWay = last = null;
}

async function pngOf(store: PageStore, rec: NoteRecord, id: string) {
	const bytes = pendingBytes(rec, id) ?? (rec.pageId === null ? null : await readImageBytes(store, rec.pageId, id));
	if (!bytes) throw new Error("the picture's file is not there");
	const bitmap = await createImageBitmap(new Blob([bytes])), dots = { width: bitmap.width, height: bitmap.height };
	const canvas = createEl("canvas"), ctx = Object.assign(canvas, dots).getContext("2d");
	ctx?.drawImage(bitmap, 0, 0);
	bitmap.close();
	if (!ctx) throw new Error("Canvas unavailable");
	const print = printOf(canvas), png = await canvasFile(canvas);
	canvas.width = canvas.height = 0;
	if (!png) throw new Error("no PNG was made");
	return { file: new File([png], "image.png", { type: "image/png" }), dots, print };
}

async function toClipboard(o: InkOverlayPlugin, ink: InlineInkStore, copy: Copy, id?: string) {
	const path = o.filePath(), rec = path ? ink.byPath.get(path) : undefined, store = imageStore(o.view.state.field(editorInfoField).app);
	const image = orderedImages(pageImages(o, ink).filter(i => (id === undefined ? o.selection.hasImage(i.id) : i.id === id))).at(-1);
	if (!rec || !store || !image) throw new Error("no picture to copy");
	const shown = { width: image.width * o.fontZoom, height: image.height * o.fontZoom };
	const picture = pngOf(store, rec, image.id).then(made => ({ ...made, shown }));
	const file = picture.then(made => {
		if (!newest(copy)) throw new Error("something else was copied");
		return made.file;
	});
	file.catch(() => {});
	try {
		const win = o.winRef as typeof window;
		await win.navigator.clipboard.write([new win.ClipboardItem({ "image/png": file })]);
		const { dots, print } = await picture;
		last = { dots, print, shown };
	} catch (err) {
		if (newest(copy)) throw err;
	}
	return picture;
}

export function copyPicture(o: InkOverlayPlugin, ink: InlineInkStore, id?: string): void {
	const copy: Copy = underWay = { picture: Promise.resolve(null), ink: inkClipboardMarker(), left: false };
	noteWriting(o.container);
	const doc = o.container?.ownerDocument, win = doc?.defaultView;
	const left = () => { copy.left = true; }, over = () => { if (underWay === copy) underWay = null; };
	win?.addEventListener("blur", left);
	for (const type of ["copy", "cut"] as const) doc?.addEventListener(type, over, true);
	const late = new Promise<never>((_, refuse) => { window.setTimeout(() => refuse(new Error("the copy took too long")), COPY_MS); });
	copy.picture = Promise.race([toClipboard(o, ink, copy, id), late]).catch((err: unknown) => {
		if (newest(copy)) {
			console.error("[handwriting] copy a picture", err);
			new Notice(tl("Handwriting: {reason}", { reason: tl("the image could not be encoded") }));
		}
		return null;
	}).finally(() => {
		win?.removeEventListener("blur", left);
		for (const type of ["copy", "cut"] as const) doc?.removeEventListener(type, over, true);
		over();
	});
}
