import { Platform } from "obsidian";
import type { InlineInkStore, NoteRecord } from "../inline/InlineInkStore";
import type { ImageData } from "../model/PageData";
import { canvasFile, decodeImage, decodeSize } from "./NoteImageDecode";
import { imageStore, readImageBytes } from "./NoteImageFiles";
import { missingImageText } from "./NoteImageLayer";
import { pendingBytes } from "./NoteImageStore";
import { BEHIND_ALPHA, isBehind, orderedImages } from "./NoteImage";
import { dropUnder, settleUnders, underLayer } from "./NoteImageUnder";

type Asset = { canvas: HTMLCanvasElement; size: ReturnType<typeof decodeSize>; url?: string; link?: string };
type Generation = {
	path: string;
	page: string | null | undefined;
	places: readonly ImageData[];
	assets: Map<string, Asset>;
	preview: Map<string, Asset>;
	loading?: Promise<void>;
	retry?: number;
};
let host: { ink: InlineInkStore; app: object; changed: (path: string) => void } | undefined;
let pages = new WeakMap<NoteRecord, Generation>();

function release(assets: Map<string, Asset>) {
	for (const { canvas, link } of assets.values()) {
		canvas.width = canvas.height = 0;
		if (link) URL.revokeObjectURL(link);
	}
	assets.clear();
}

function discard(gen: Generation) {
	release(gen.assets);
	release(gen.preview);
}

function carryPreview(old: Generation, gen: Generation) {
	if (old.path === gen.path && old.page === gen.page) {
		for (const i of gen.places) {
			const asset = old.assets.get(i.id) ?? old.preview.get(i.id);
			if (!asset) continue;
			const size = decodeSize(i, activeWindow.devicePixelRatio || 1, 1);
			if (asset.size.width !== size.width || asset.size.height !== size.height) continue;
			gen.preview.set(i.id, asset);
			if (!old.assets.delete(i.id)) old.preview.delete(i.id);
		}
	}
	discard(old);
}

export function provideImages(ink: InlineInkStore, app: object, changed: (path: string) => void) {
	host = { ink, app, changed };
}
export function forgetImages() {
	if (host) for (const rec of host.ink.byPath.values()) {
		const gen = pages.get(rec);
		if (gen) discard(gen);
	}
	host = undefined;
	pages = new WeakMap();
}

export function placesFor(path: string | undefined): readonly ImageData[] {
	return path === undefined ? [] : host?.ink.images(path) ?? [];
}

async function bitmap(app: object, rec: NoteRecord, i: ImageData, scale: number) {
	const store = imageStore(app);
	const bytes = pendingBytes(rec, i.id) ?? (store && rec.pageId ? await readImageBytes(store, rec.pageId, i.id) : null);
	return bytes ? decodeImage(bytes, decodeSize(i, scale, 1)) : null;
}

export function loadImages(path: string): Promise<void> | undefined {
	const owner = host, rec = owner?.ink.byPath.get(path);
	if (!rec || !owner) return;
	const places = owner.ink.images(path);
	const old = pages.get(rec);
	if (!places.length) {
		if (old) discard(old);
		pages.delete(rec);
		return;
	}
	const same = old && old.path === path && old.page === rec.pageId && old.places === places;
	if (same && (!old.retry || Date.now() < old.retry)) return old.loading;
	const gen: Generation = { path, page: rec.pageId, places, assets: same ? old.assets : new Map<string, Asset>(), preview: new Map() };
	if (old && !same) carryPreview(old, gen);
	pages.set(rec, gen);
	const current = () => {
		if (owner !== host || pages.get(rec) !== gen) return false;
		if (rec === owner.ink.byPath.get(path) && rec.pageId === gen.page && owner.ink.images(path) === places) return true;
		discard(gen);
		pages.delete(rec);
		return false;
	};
	let at = 0;
	const decodeNext = async () => {
		while (current() && at < places.length) {
			const i = places[at++]!;
			if (gen.assets.has(i.id)) continue;
			let data: ImageBitmap | null = null;
			try {
				const scale = activeWindow.devicePixelRatio || 1;
				data = await bitmap(owner.app, rec, i, scale);
				if (!current()) return;
				if (!data) continue;
				const canvas = createEl("canvas");
				canvas.width = data.width;
				canvas.height = data.height;
				const ctx = canvas.getContext("2d");
				if (!ctx) continue;
				ctx.drawImage(data, 0, 0);
				data.close();
				data = null;
				const asset: Asset = { canvas, size: decodeSize(i, scale, 1) };
				if (isBehind(i)) {
					const file = await canvasFile(canvas);
					if (!current()) {
						canvas.width = canvas.height = 0;
						return;
					}
					if (file) asset.link = URL.createObjectURL(file);
				}
				gen.assets.set(i.id, asset);
			} catch {
				/* empty */
			} finally {
				data?.close();
			}
		}
	};
	const count = Platform.isMobileApp ? Math.min(2, places.length) : 1;
	gen.loading = Promise.all(Array.from({ length: count }, decodeNext)).then(() => {
		if (!current()) return;
		release(gen.preview);
		if (gen.assets.size < places.length) gen.retry = Date.now() + 1500;
		gen.loading = undefined;
		owner.changed(path);
	});
	return gen.loading;
}

function generationFor(path: string) {
	const rec = host?.ink.byPath.get(path);
	const gen = rec && pages.get(rec);
	return gen && gen.path === path && gen.page === rec?.pageId && gen.places === placesFor(path) ? gen : undefined;
}

function assetsFor(path: string) {
	return generationFor(path)?.assets;
}

function draw(ctx: CanvasRenderingContext2D, i: ImageData, zoom: number, source?: CanvasImageSource | null) {
	const x = i.x * zoom, y = i.y * zoom, w = i.width * zoom, h = i.height * zoom;
	if (source) {
		ctx.drawImage(source, x, y, w, h);
		return;
	}
	ctx.save();
	ctx.beginPath();
	ctx.rect(x, y, w, h);
	ctx.clip();
	ctx.strokeStyle = ctx.fillStyle = "#888";
	ctx.strokeRect(x, y, w, h);
	ctx.textAlign = "center";
	ctx.textBaseline = "middle";
	ctx.fillText(missingImageText(), x + w / 2, y + h / 2, w);
	ctx.restore();
}

function drawFaded(ctx: CanvasRenderingContext2D, i: ImageData, zoom: number, source?: CanvasImageSource | null) {
	const alpha = ctx.globalAlpha;
	ctx.globalAlpha = alpha * BEHIND_ALPHA;
	try { draw(ctx, i, zoom, source); } finally { ctx.globalAlpha = alpha; }
}

const SVG_NS = "http://www.w3.org/2000/svg";

function dataUrl(a: Asset): string | null {
	try {
		return a.url ??= a.canvas.toDataURL();
	} catch {
		return null;
	}
}

function appendPicture(svg: SVGSVGElement, box: { x: number; y: number; width: number; height: number }, href: string | undefined, faded: boolean) {
	const el = svg.ownerDocument.createElementNS(SVG_NS, href ? "image" : "rect");
	if (faded) el.setAttribute("opacity", String(BEHIND_ALPHA));
	el.setAttribute("x", String(box.x));
	el.setAttribute("y", String(box.y));
	el.setAttribute("width", String(box.width));
	el.setAttribute("height", String(box.height));
	if (href) {
		el.setAttribute("href", href);
		el.setAttribute("preserveAspectRatio", "none");
		svg.appendChild(el);
		return;
	}
	el.setAttribute("fill", "none");
	el.setAttribute("stroke", "#888");
	svg.appendChild(el);
	const label = svg.ownerDocument.createElementNS(SVG_NS, "text");
	label.textContent = missingImageText();
	label.setAttribute("x", String(box.x + box.width / 2));
	label.setAttribute("y", String(box.y + box.height / 2));
	label.setAttribute("text-anchor", "middle");
	label.setAttribute("fill", "#888");
	if (faded) label.setAttribute("opacity", String(BEHIND_ALPHA));
	svg.appendChild(label);
}

export function drawImages(ctx: CanvasRenderingContext2D, path: string, images: readonly ImageData[], zoom: number) {
	const layer = ctx.canvas as HTMLCanvasElement | undefined;
	const paged = !!layer && typeof layer === "object" && "parentElement" in layer && !!layer.parentElement;
	const under = paged && images.some(isBehind) ? underLayer(layer) : null;
	if (!under && paged) dropUnder(layer);
	if (!images.length) return;
	if (under && layer) {
		const m = ctx.getTransform();
		under.setAttribute("viewBox", `${-m.e / m.a} ${-m.f / m.d} ${layer.width / m.a} ${layer.height / m.d}`);
	}
	const gen = generationFor(path);
	for (const i of images) {
		const asset = gen?.assets.get(i.id) ?? gen?.preview.get(i.id);
		if (!isBehind(i)) draw(ctx, i, zoom, asset?.canvas);
		else if (under) appendPicture(under, { x: i.x * zoom, y: i.y * zoom, width: i.width * zoom, height: i.height * zoom }, asset ? asset.link ?? dataUrl(asset) ?? undefined : undefined, false);
		else drawFaded(ctx, i, zoom, asset?.canvas);
	}
}

export async function snipImages(ctx: CanvasRenderingContext2D, rec: NoteRecord, images: readonly ImageData[],
	vp: { x0: number; y0: number; x1: number; y1: number; scale: number }) {
	const app = host?.app;
	for (const i of orderedImages(images)) {
		if (i.x >= vp.x1 || i.y >= vp.y1 || i.x + i.width <= vp.x0 || i.y + i.height <= vp.y0) continue;
		let data: ImageBitmap | null = null;
		try {
			if (app) data = await bitmap(app, rec, i, vp.scale);
		} catch {
			/* empty */
		}
		try {
			if (isBehind(i)) drawFaded(ctx, i, vp.scale, data);
			else draw(ctx, i, vp.scale, data);
		} finally { data?.close(); }
	}
}

type MobileSheet = Pick<Generation, "page" | "places" | "assets"> & { record: NoteRecord };
const mobileSheets = new WeakMap<HTMLElement, Map<string, MobileSheet>>();
let mobileSheet: { path: string; assets: ReadonlyMap<string, Asset> } | undefined;

export function withMobileImages(div: HTMLElement, path: string, build: () => void): void {
	const record = host?.ink.byPath.get(path), places = placesFor(path);
	if (!record || !places.length) return build();
	let notes = mobileSheets.get(div);
	if (!notes) mobileSheets.set(div, notes = new Map<string, MobileSheet>());
	let sheet = notes.get(path);
	if (!sheet || sheet.record !== record || sheet.page !== record.pageId || sheet.places !== places) {
		sheet = { record, page: record.pageId, places, assets: new Map(assetsFor(path)) };
		notes.set(path, sheet);
	}
	const previous = mobileSheet;
	mobileSheet = { path, assets: sheet.assets };
	try {
		build();
		settleUnders();
	} finally { mobileSheet = previous; }
}

const ROOM_CLASS = "handwriting-embed-ink-room";

export function appendImages(layer: SVGSVGElement, path: string, images: readonly ImageData[], by = 0) {
	const under = images.some(isBehind) && !layer.classList?.contains(ROOM_CLASS) ? underLayer(layer) : null;
	if (!under) dropUnder(layer);
	if (!images.length) return;
	const ready = mobileSheet?.path === path ? mobileSheet.assets : undefined;
	const assets = ready ?? assetsFor(path);
	for (const i of images) {
		const a = assets?.get(i.id);
		if (ready && !a) continue;
		const href = a ? dataUrl(a) : undefined;
		if (href === null) continue;
		const behind = isBehind(i);
		appendPicture(behind && under ? under : layer, { x: i.x, y: i.y + by, width: i.width, height: i.height }, href, behind && !under);
	}
}
