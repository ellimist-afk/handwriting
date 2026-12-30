import { tl } from "../i18n/tl";
import type { InkOverlayPlugin } from "../inline/InkOverlay";
import type { InlineInkStore, NoteRecord } from "../inline/InlineInkStore";
import type { ImageData } from "../model/PageData";
import { imageBox, isBehind, orderedImages, type ImageCamera } from "./NoteImage";
import { canvasFile, decodeImage, decodeSize, steppedDecodeSize } from "./NoteImageDecode";
import { watchRightClicks } from "./NoteImageDepth";
import { imageStore, readImageBytes } from "./NoteImageFiles";
import { pendingBytes } from "./NoteImageStore";

type Surface = {
	frame: HTMLDivElement;
	canvas: HTMLCanvasElement;
	request?: { size: string; retryAt?: number };
	under?: boolean;
	link?: string;
};
type Behind = {
	band: HTMLDivElement;
	root: HTMLDivElement;
	watch: MutationObserver | null;
};
type Plane = {
	root: HTMLDivElement;
	behind?: Behind;
	unwatch?: () => void;
	app: object;
	queue: LoadQueue;
	record?: NoteRecord;
	pageId?: string | null;
	cells: Map<string, Surface>;
};
const planes = new WeakMap<InkOverlayPlugin, Plane>();

let behindPictureBox: (view: InkOverlayPlugin) => HTMLElement | null = () => null;
let removeBehindPictureBox: (view: InkOverlayPlugin) => void = () => {};

export function provideBehindBox(make: typeof behindPictureBox, remove: typeof removeBehindPictureBox): void {
	behindPictureBox = make;
	removeBehindPictureBox = remove;
}

function followInk(view: InkOverlayPlugin, behind: Behind): void {
	const band = view.container?.style, layer = view.inkLayer?.style;
	if (band) {
		const to = behind.band.style;
		for (const key of ["left", "top", "width", "height", "transform"] as const) {
			if (to[key] !== band[key]) to[key] = band[key];
		}
	}
	const transform = layer?.transform ?? "";
	if (behind.root.style.transform !== transform) behind.root.style.transform = transform;
}

function behindStack(view: InkOverlayPlugin, plane: Plane): Behind | null {
	const box = behindPictureBox(view);
	if (!box) {
		if (plane.behind) dropBehind(view, plane);
		return null;
	}
	if (plane.behind?.band.parentElement === box) return plane.behind;
	if (plane.behind) dropBehind(view, plane, false);
	const band = box.createDiv();
	band.setCssStyles({ position: "absolute", overflow: "hidden" });
	const root = band.createDiv({ cls: "handwriting-note-images" });
	const behind: Behind = { band, root, watch: null };
	if (typeof MutationObserver !== "undefined" && view.container && view.inkLayer) {
		behind.watch = new MutationObserver(() => followInk(view, behind));
		const style = { attributes: true, attributeFilter: ["style"] };
		behind.watch.observe(view.container, style);
		behind.watch.observe(view.inkLayer, style);
	}
	plane.behind = behind;
	followInk(view, behind);
	return behind;
}

function dropBehind(view: InkOverlayPlugin, plane: Plane, box = true): void {
	const behind = plane.behind;
	if (behind) {
		while (behind.root.firstChild) plane.root.appendChild(behind.root.firstChild);
		behind.watch?.disconnect();
		behind.band.remove();
		plane.behind = undefined;
	}
	if (box) removeBehindPictureBox(view);
}

export function imageFrame(view: InkOverlayPlugin, id: string): HTMLElement | undefined {
	return planes.get(view)?.cells.get(id)?.frame;
}

type Load = {
	plane: Plane;
	cell: Surface;
	id: string;
	rec: NoteRecord;
	size: ReturnType<typeof decodeSize>;
	distance: number;
};
type LoadQueue = { active: number; waiting: Map<Surface, Load> };
const loads = new WeakMap<object, LoadQueue>();
const maxLoads = 4;
const noApp = {};

function startLoads(queue: LoadQueue): void {
	while (queue.active < maxLoads) {
		let next: Load | undefined;
		for (const load of queue.waiting.values()) {
			if (!next || load.distance < next.distance) next = load;
		}
		if (!next) return;
		queue.waiting.delete(next.cell);
		queue.active++;
		void fill(next).finally(() => {
			queue.active--;
			startLoads(queue);
		});
	}
}

export function mountImages(view: InkOverlayPlugin, layer: HTMLElement, host?: object | null): void {
	closeImages(view);
	const app = host ?? noApp;
	let queue = loads.get(app);
	if (!queue) {
		queue = { active: 0, waiting: new Map() };
		loads.set(app, queue);
	}
	const root = layer.createDiv({ cls: "handwriting-note-images" });
	root.setAttribute("aria-hidden", "true");
	planes.set(view, { root, app, queue, cells: new Map(), unwatch: watchRightClicks(view) });
}

function unlink(cell: Surface): void {
	if (cell.link) URL.revokeObjectURL(cell.link);
	cell.link = undefined;
}

function release(plane: Plane, cell: Surface): void {
	plane.queue.waiting.delete(cell);
	cell.request = undefined;
	cell.canvas.width = cell.canvas.height = 0;
	unlink(cell);
	cell.frame.remove();
}

export function closeImages(view: InkOverlayPlugin): void {
	const plane = planes.get(view);
	if (!plane) return;
	for (const cell of plane.cells.values()) release(plane, cell);
	plane.cells.clear();
	dropBehind(view, plane);
	plane.unwatch?.();
	plane.root.remove();
	planes.delete(view);
}

export function missingImageText(): string {
	return tl("Missing image");
}

async function fill({ plane, cell, id, rec, size }: Load): Promise<void> {
	const key = cell.request;
	if (!key) return;
	const current = () => cell.request === key && plane.cells.get(id) === cell && plane.record === rec && plane.pageId === rec.pageId;
	if (!current()) return;
	let bitmap: ImageBitmap | undefined;
	try {
		const store = imageStore(plane.app);
		let bytes = pendingBytes(rec, id) ?? (store && rec.pageId ? await readImageBytes(store, rec.pageId, id) : null);
		if (!current()) return;
		if (!bytes) throw new Error("Missing file");
		if (cell.under) {
			bitmap = await decodeImage(bytes, size);
			bytes = null;
			if (!current()) return;
			const canvas = createEl("canvas");
			canvas.width = size.width;
			canvas.height = size.height;
			const ctx = canvas.getContext("2d");
			if (!ctx) throw new Error("Canvas unavailable");
			ctx.drawImage(bitmap, 0, 0, size.width, size.height);
			bitmap.close();
			bitmap = undefined;
			const file = await canvasFile(canvas);
			canvas.width = canvas.height = 0;
			if (!current()) return;
			if (!file) throw new Error("Canvas unavailable");
			const link = URL.createObjectURL(file);
			const img = createEl("img");
			img.alt = "";
			img.draggable = false;
			img.setCssStyles({ display: "block", width: "100%", height: "100%", maxWidth: "none" });
			img.src = link;
			try {
				await img.decode();
			} catch (error) {
				URL.revokeObjectURL(link);
				throw error;
			}
			if (!current()) {
				URL.revokeObjectURL(link);
				return;
			}
			unlink(cell);
			cell.link = link;
			cell.canvas.width = cell.canvas.height = 0;
			cell.frame.classList.remove("is-missing");
			cell.frame.replaceChildren(img);
			return;
		}
		bitmap = await decodeImage(bytes, size);
		if (!current()) return;
		const canvas = cell.canvas;
		canvas.width = size.width;
		canvas.height = size.height;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("Canvas unavailable");
		ctx.drawImage(bitmap, 0, 0, size.width, size.height);
		cell.frame.classList.remove("is-missing");
		cell.frame.replaceChildren(canvas);
		unlink(cell);
	} catch {
		if (!current()) return;
		cell.canvas.width = cell.canvas.height = 0;
		unlink(cell);
		key.retryAt = Date.now() + 1500;
		cell.frame.classList.add("is-missing");
		cell.frame.textContent = missingImageText();
	} finally {
		bitmap?.close();
	}
}

function place(view: InkOverlayPlugin, plane: Plane, rec: NoteRecord, image: ImageData, cam: ImageCamera, index: number, root: HTMLElement): void {
	const { id } = image, box = imageBox(image, cam), under = root !== plane.root;
	let cell = plane.cells.get(id);
	if (!cell) {
		const frame = root.createDiv({ cls: "handwriting-note-image" });
		cell = { frame, canvas: createEl("canvas"), under };
		plane.cells.set(id, cell);
	} else {
		if (cell.frame.parentElement && cell.frame.parentElement !== root) root.appendChild(cell.frame);
		cell.under = under;
	}
	cell.frame.setCssStyles({
		transform: "translate(" + box.x + "px," + box.y + "px)",
		width: box.width + "px", height: box.height + "px", zIndex: String(index),
	});
	const size = under ? steppedDecodeSize(image, box, view.cssScale, view.dpr) : decodeSize(box, view.cssScale, view.dpr);
	const key = (under ? "under " : "") + size.width + "x" + size.height;
	const waiting = plane.queue.waiting;
	const dx = box.x + box.width / 2 - view.cssWidth / 2;
	const dy = box.y + box.height / 2 - view.cssHeight / 2;
	const distance = dx * dx + dy * dy;
	if (cell.request?.size === key && (cell.request.retryAt === undefined || Date.now() < cell.request.retryAt)) {
		const pending = waiting.get(cell);
		if (pending) pending.distance = distance;
		return;
	}
	cell.request = { size: key };
	waiting.set(cell, { plane, cell, id, rec, size, distance });
}

export function paintImages(view: InkOverlayPlugin, ink: InlineInkStore, path: string | null, cam: ImageCamera): void {
	const plane = planes.get(view);
	if (!plane) return;
	const rec = path ? ink.byPath.get(path) : undefined;
	const changed = rec !== plane.record || rec?.pageId !== plane.pageId;
	plane.record = rec;
	plane.pageId = rec?.pageId;
	const images = path ? ink.images(path) : [];
	if (!images.length && !plane.cells.size && !plane.behind) return;
	const visible = orderedImages(images).filter(i => {
		const b = imageBox(i, cam);
		return b.x < view.cssWidth && b.y < view.cssHeight && b.x + b.width > 0 && b.y + b.height > 0;
	});
	const ids = new Set(visible.map(i => i.id));
	for (const [id, cell] of plane.cells) {
		if (changed || !ids.has(id)) {
			release(plane, cell);
			plane.cells.delete(id);
		}
	}
	const behind = rec && images.some(isBehind) ? behindStack(view, plane) : null;
	if (!behind && plane.behind) dropBehind(view, plane);
	if (behind) followInk(view, behind);
	if (rec) visible.forEach((image, index) => place(view, plane, rec, image, cam, index, behind && isBehind(image) ? behind.root : plane.root));
	startLoads(plane.queue);
}
