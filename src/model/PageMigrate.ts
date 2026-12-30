import { InkPoint, InkTool, computeBBox, isStrokeGen } from "../ink/Stroke";
import { validColumnRef } from "../ink/ColumnRef";
import { isOpaqueAttachment, liveAttachments, readAttachment, unknownAttachmentKeys, type AttachmentData } from "../inline/InkAttachments";
import {
	coord,
	emptyPage,
	isSafePageId,
	KNOWN_BOX,
	KNOWN_IMAGE,
	KNOWN_STROKE,
	KNOWN_TOP,
	MAX_WIDTH,
	nonEmptyStr,
	NOTE_PAPER_KINDS,
	type NotePaperKind,
	num,
	type PageData,
	type PdfLinkData,
	type PointLoss,
	readLineAnchor,
	str,
	unknownKeys,
	unpackPoints,
	unpackPointsV2,
} from "./PageData";

export interface DecodeLoss {
	unusableId: number;
	unreadablePoints: number;
	unknownPointKeys: number;
	partialPoints: number;
	unreadableBoxes: number;
	unusableBoxes: number;
	unreadableImages: number;
	unusableImages: number;
	unreadableStrokes: number;
	unreadableStrokeList: boolean;
	unreadableBoxList: boolean;
	unreadableImageList: boolean;
	unusableAttachments: number;
	unreadableAttachmentList: boolean;
}

export function emptyDecodeLoss(): DecodeLoss {
	return {
		unusableId: 0,
		unreadablePoints: 0,
		unknownPointKeys: 0,
		partialPoints: 0,
		unreadableBoxes: 0,
		unusableBoxes: 0,
		unreadableImages: 0,
		unusableImages: 0,
		unreadableStrokes: 0,
		unreadableStrokeList: false,
		unreadableBoxList: false,
		unreadableImageList: false,
		unusableAttachments: 0,
		unreadableAttachmentList: false,
	};
}

export function wasLossy(loss: DecodeLoss): boolean {
	return (
		loss.unusableId > 0 ||
		loss.unreadablePoints > 0 ||
		loss.unknownPointKeys > 0 ||
		loss.partialPoints > 0 ||
		loss.unreadableBoxes > 0 ||
		loss.unusableBoxes > 0 ||
		loss.unreadableImages > 0 ||
		loss.unusableImages > 0 ||
		loss.unreadableStrokes > 0 ||
		loss.unreadableStrokeList ||
		loss.unreadableBoxList ||
		loss.unreadableImageList ||
		loss.unusableAttachments > 0 ||
		loss.unreadableAttachmentList
	);
}

export function onlyUnknownPointKeys(loss: DecodeLoss): boolean {
	return loss.unknownPointKeys > 0 && !wasLossy({ ...loss, unknownPointKeys: 0 });
}

export function describeDecodeLoss(loss: DecodeLoss): string {
	const groups: string[] = [];
	const parts: string[] = [];
	if (loss.unreadableStrokes > 0) parts.push(`${loss.unreadableStrokes} unreadable`);
	if (loss.unusableId > 0) parts.push(`${loss.unusableId} with no usable id`);
	const unreadablePoints = loss.unreadablePoints + loss.unknownPointKeys;
	if (unreadablePoints > 0) parts.push(`${unreadablePoints} with unreadable points`);
	if (loss.partialPoints > 0) parts.push(`${loss.partialPoints} missing some points`);
	if (parts.length > 0) groups.push(`strokes ${parts.join(", ")}`);
	const boxes: string[] = [];
	if (loss.unreadableBoxes > 0) boxes.push(`${loss.unreadableBoxes} unreadable`);
	if (loss.unusableBoxes > 0) boxes.push(`${loss.unusableBoxes} with no usable id or position`);
	if (boxes.length > 0) groups.push(`text boxes ${boxes.join(", ")}`);
	const images: string[] = [];
	if (loss.unreadableImages > 0) images.push(`${loss.unreadableImages} unreadable`);
	if (loss.unusableImages > 0) images.push(`${loss.unusableImages} with no usable id or position`);
	if (images.length > 0) groups.push(`images ${images.join(", ")}`);
	if (loss.unusableAttachments > 0) groups.push(`attachments ${loss.unusableAttachments} unusable`);
	const lists: string[] = [];
	if (loss.unreadableStrokeList) lists.push("strokes");
	if (loss.unreadableBoxList) lists.push("text boxes");
	if (loss.unreadableImageList) lists.push("images");
	if (loss.unreadableAttachmentList) lists.push("attachments");
	if (lists.length > 0) groups.push(`${lists.join(", ")} not a readable list`);
	return `partly decodable sidecar: ${groups.join("; ")}`;
}

function unreadableList(v: unknown): boolean {
	return v !== undefined && !Array.isArray(v);
}

function readPdfLink(item: unknown): PdfLinkData | null {
	if (!item || typeof item !== "object" || Array.isArray(item)) return null;
	const link = item as Partial<PdfLinkData>;
	if (typeof link.id !== "string" || !link.id) return null;
	if (typeof link.page !== "number" || !Number.isSafeInteger(link.page) || link.page < 1) return null;
	if (typeof link.target?.path !== "string" || !link.target.path) return null;
	if (!Array.isArray(link.strokeIds) || !link.strokeIds.length) return null;
	if (!link.strokeIds.every((id) => typeof id === "string" && id !== "")) return null;
	return item as PdfLinkData;
}

export type PdfLinkEntry = { link: PdfLinkData } | { record: unknown };

export function pdfLinkEntries(value: unknown): PdfLinkEntry[] | null {
	if (!Array.isArray(value)) return null;
	const ids = new Set<string>();
	const strokes = new Set<string>();
	const entries: PdfLinkEntry[] = [];
	for (const item of value as unknown[]) {
		const link = readPdfLink(item);
		if (link === null) {
			entries.push({ record: item });
			continue;
		}
		if (ids.has(link.id)) return null;
		ids.add(link.id);
		for (const id of link.strokeIds) {
			if (strokes.has(id)) return null;
			strokes.add(id);
		}
		entries.push({ link });
	}
	return entries;
}

function isPdfLinkList(value: unknown): value is PdfLinkData[] {
	return pdfLinkEntries(value)?.every((entry) => "link" in entry) === true;
}

export function migratePageData(
	raw: unknown,
	fallbackPageId: string,
	loss?: DecodeLoss
): PageData {
	const page = emptyPage(fallbackPageId);
	if (!raw || typeof raw !== "object") return page;
	const o = raw as Record<string, unknown>;
	page.pageId = isSafePageId(o.pageId) ? o.pageId : fallbackPageId;
	if (o.surface === "inline") page.surface = "inline";
	if (o.surface === "pdf") page.surface = "pdf";
	if (o.surface === "slides") page.surface = "slides";
	if (o.surface === "canvas-board") page.surface = "canvas-board";
	if (o.surface === "block") page.surface = "block";
	if (typeof o.coordSpace === "string" && o.coordSpace !== "") page.coordSpace = o.coordSpace;
	if (o.deck && typeof o.deck === "object") {
		const d = o.deck as Record<string, unknown>;
		const w = coord(d.width);
		const h = coord(d.height);
		if (w !== undefined && h !== undefined && w > 0 && h > 0) page.deck = { width: w, height: h };
	}
	if (page.surface === "block" && o.blockBox && typeof o.blockBox === "object") {
		const b = o.blockBox as Record<string, unknown>;
		const w = coord(b.width);
		const h = coord(b.height);
		if (w !== undefined && h !== undefined && w > 0 && h > 0) {
			page.blockBox = { width: w, height: h };
			const made = coord(b.madeWidth);
			if (made !== undefined && made > 0) page.blockBox.madeWidth = made;
			const strip = coord(b.strip);
			if (strip !== undefined && strip > 0 && strip < w) page.blockBox.strip = strip;
			if (b.locked === true) page.blockBox.locked = true;
		}
	}
	if (Array.isArray(o.slides)) {
		const list: { index: number; hash: string }[] = [];
		for (const item of o.slides) {
			if (!item || typeof item !== "object") continue;
			const s = item as Record<string, unknown>;
			const index = num(s.index);
			const hash = nonEmptyStr(s.hash);
			if (index === undefined || !Number.isInteger(index) || index < 0 || !hash) continue;
			list.push({ index, hash });
		}
		if (list.length > 0) page.slides = list;
	}
	if (typeof o.fontRefPx === "number" && Number.isFinite(o.fontRefPx) && o.fontRefPx > 0) {
		page.fontRefPx = o.fontRefPx;
	}
	if (validColumnRef(o.columnRefPx)) page.columnRefPx = o.columnRefPx;
	if (Array.isArray(o.pdfPaths)) {
		const paths = o.pdfPaths.filter((p): p is string => typeof p === "string" && p !== "");
		if (paths.length > 0) page.pdfPaths = paths;
	}
	if (Array.isArray(o.boardPaths)) {
		const paths = o.boardPaths.filter((p): p is string => typeof p === "string" && p !== "");
		if (paths.length > 0) page.boardPaths = paths;
	}
	if (typeof o.noteCanvas === "boolean") page.noteCanvas = o.noteCanvas;
	if (NOTE_PAPER_KINDS.includes(o.notePaper as NotePaperKind)) page.notePaper = o.notePaper as NotePaperKind;
	page.unknownTop = unknownKeys(o, KNOWN_TOP);
	if (page.blockBox) delete page.unknownTop.blockBox;
	if (page.surface === "canvas-board" && Array.isArray(o.gone) && o.gone.every((value: unknown): value is NonNullable<PageData["gone"]>[number] => {
		if (typeof value !== "object" || value === null) return false;
		const entry = value as Record<string, unknown>;
		return Object.keys(entry).length === 4 &&
			typeof entry.id === "string" && entry.id.length > 0 &&
			typeof entry.form === "string" && /^\d+:\d+:\d+$/.test(entry.form) &&
			typeof entry.n === "number" && Number.isSafeInteger(entry.n) && entry.n > 0 &&
			typeof entry.live === "boolean";
	})) {
		page.gone = o.gone;
		delete page.unknownTop.gone;
	}
	if (page.surface === "pdf" && isPdfLinkList(o.pdfLinks)) {
		page.pdfLinks = o.pdfLinks;
		delete page.unknownTop.pdfLinks;
	}
	if (o.noteCanvas !== undefined && page.noteCanvas === undefined) page.unknownTop.noteCanvas = o.noteCanvas;
	if (o.notePaper !== undefined && page.notePaper === undefined) page.unknownTop.notePaper = o.notePaper;

	if (loss && unreadableList(o.textBoxes)) loss.unreadableBoxList = true;
	if (Array.isArray(o.textBoxes)) {
		for (const item of o.textBoxes) {
			if (!item || typeof item !== "object") {
				if (loss) loss.unreadableBoxes++;
				continue;
			}
			const b = item as Record<string, unknown>;
			const id = isSafePageId(b.id) ? b.id : undefined;
			const x = coord(b.x);
			const y = coord(b.y);
			if (!id || x === undefined || y === undefined) {
				if (loss) loss.unusableBoxes++;
				continue;
			}
			page.textBoxes.push({
				id,
				x,
				y,
				width: num(b.width) ?? 320,
				z: num(b.z) ?? 0,
			});
			const extra = unknownKeys(b, KNOWN_BOX);
			if (Object.keys(extra).length > 0) page.unknownByObject[id] = extra;
		}
	}

	if (loss && unreadableList(o.images)) loss.unreadableImageList = true;
	if (Array.isArray(o.images)) {
		for (const item of o.images) {
			if (!item || typeof item !== "object") {
				if (loss) loss.unreadableImages++;
				continue;
			}
			const im = item as Record<string, unknown>;
			const id = isSafePageId(im.id) ? im.id : undefined;
			const x = coord(im.x);
			const y = coord(im.y);
			if (!id || x === undefined || y === undefined) {
				if (loss) loss.unusableImages++;
				continue;
			}
			page.images.push({
				id,
				x,
				y,
				width: num(im.width) ?? 320,
				height: num(im.height) ?? 240,
				z: num(im.z) ?? 0,
			});
			const extra = unknownKeys(im, KNOWN_IMAGE);
			if (Object.keys(extra).length > 0) page.unknownByObject[id] = extra;
		}
	}

	if (loss && unreadableList(o.strokes)) loss.unreadableStrokeList = true;
	if (Array.isArray(o.strokes)) {
		const taken = fileObjectIds(o);
		const variants = new Map<string, Array<Record<string, unknown>>>();
		for (const item of o.strokes) {
			if (!item || typeof item !== "object") {
				if (loss) loss.unreadableStrokes++;
				continue;
			}
			const s = item as Record<string, unknown>;
			let id = isSafePageId(s.id) ? s.id : undefined;
			if (id !== undefined) {
				const seen = variants.get(id);
				if (seen) {
					const shape = canonicalJson(s);
					if (seen.some((other) => canonicalJson(other) === shape)) continue;
					seen.push(s);
					let n = 2;
					while (taken.has(`${id}-${n}`)) n++;
					const own = `${id}-${n}`;
					taken.add(own);
					id = isSafePageId(own) ? own : undefined;
				} else {
					variants.set(id, [s]);
				}
			}
			if (!id) {
				if (loss) loss.unusableId++;
				continue;
			}
			const sample: PointLoss = { lost: false };
			const points = Array.isArray(s.ptsd)
				? unpackPointsV2(s.ptsd, sample)
				: Array.isArray(s.pts)
					? unpackPoints(s.pts, sample)
					: Array.isArray(s.points)
						? unpackObjectPoints(s.points, sample)
						: [];
			if (points.length === 0) {
				if (loss && sample.lost) loss.unreadablePoints++;
				else if (
					loss &&
					s.ptsd === undefined &&
					s.pts === undefined &&
					s.points === undefined &&
					Object.keys(unknownKeys(s, KNOWN_STROKE)).length > 0
				) {
					loss.unknownPointKeys++;
				}
				continue;
			}
			if (loss && sample.lost) loss.partialPoints++;
			const rawWidth = num(s.width);
			const width =
				rawWidth !== undefined && rawWidth > 0 && rawWidth <= MAX_WIDTH ? rawWidth : 2.2;
			const tool: InkTool = s.tool === "highlighter" ? "highlighter" : "pen";
			const lineAnchor = readLineAnchor(s.lineAnchor);
			page.strokes.push({
				id,
				tool,
				color: str(s.color) ?? "#4b7bec",
				width,
				points,
				bbox: computeBBox(points, width * 2),
				createdAt: num(s.createdAt) ?? 0,
				...(s.device === "mouse" ? { device: "mouse" as const } : {}),
				...(s.widthMode === "uniform" ? { widthMode: "uniform" as const } : {}),
				...(s.pressureProfile === "exp7" ? { pressureProfile: "exp7" as const } : {}),
				...(s.pressureSensitivity === "on" || s.pressureSensitivity === "off"
					? { pressureSensitivity: s.pressureSensitivity }
					: {}),
				...(isStrokeGen(s.gen) ? { gen: s.gen } : {}),
				...(Number.isInteger(s.page) && (s.page as number) >= 1
					? { page: s.page as number }
					: {}),
				...(lineAnchor ? { lineAnchor } : {}),
			});
			const extra = unknownKeys(s, KNOWN_STROKE);
			if (s.pressureProfile !== undefined && s.pressureProfile !== "exp7") {
				extra.pressureProfile = s.pressureProfile;
			}
			if (s.tool !== undefined && s.tool !== "pen" && s.tool !== "highlighter") extra.tool = s.tool;
			if (s.device !== undefined && s.device !== "mouse") extra.device = s.device;
			if (s.widthMode !== undefined && s.widthMode !== "uniform") extra.widthMode = s.widthMode;
			if (s.pressureSensitivity !== undefined && s.pressureSensitivity !== "on" && s.pressureSensitivity !== "off") {
				extra.pressureSensitivity = s.pressureSensitivity;
			}
			if (s.gen !== undefined && !isStrokeGen(s.gen)) extra.gen = s.gen;
			if (s.lineAnchor !== undefined && !lineAnchor) extra.lineAnchor = s.lineAnchor;
			if (Object.keys(extra).length > 0) page.unknownByObject[id] = extra;
		}
	}

	if (loss && unreadableList(o.attachments)) loss.unreadableAttachmentList = true;
	if (Array.isArray(o.attachments)) {
		const read: AttachmentData[] = [];
		for (const item of o.attachments) {
			const a = item && typeof item === "object" && !Array.isArray(item) ? readAttachment(item as Record<string, unknown>, isSafePageId) : null;
			if (!a) {
				if (loss) loss.unusableAttachments++;
				continue;
			}
			read.push(a);
			if (isOpaqueAttachment(a)) continue;
			const extra = unknownAttachmentKeys(item as Record<string, unknown>);
			if (Object.keys(extra).length > 0) page.unknownByObject[a.id] = extra;
		}
		const live = liveAttachments(read, new Set(page.strokes.map((s) => s.id)));
		if (live.length > 0) page.attachments = live;
	}
	return page;
}

function fileObjectIds(o: Record<string, unknown>): Set<string> {
	const out = new Set<string>();
	for (const list of [o.strokes, o.textBoxes, o.images]) {
		if (!Array.isArray(list)) continue;
		for (const item of list) {
			const id = item && typeof item === "object" ? (item as Record<string, unknown>).id : undefined;
			if (typeof id === "string") out.add(id);
		}
	}
	return out;
}

function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value && typeof value === "object") {
		const o = value as Record<string, unknown>;
		return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}

function unpackObjectPoints(arr: unknown[], loss?: PointLoss): InkPoint[] {
	const out: InkPoint[] = [];
	for (const item of arr) {
		if (!item || typeof item !== "object") continue;
		const p = item as Record<string, unknown>;
		const x = coord(p.x);
		const y = coord(p.y);
		if (x === undefined || y === undefined) continue;
		out.push({ x, y, pressure: num(p.pressure) ?? 0.5, t: num(p.t) ?? 0 });
	}
	if (loss && arr.length > 0 && out.length < arr.length) loss.lost = true;
	return out;
}

type WrittenNumber = { readonly rawJSON: string };
const RAW_JSON = JSON as unknown as { rawJSON?: (text: string) => WrittenNumber; isRawJSON?: (value: unknown) => boolean };

const isWritten = (value: unknown): value is WrittenNumber => RAW_JSON.isRawJSON?.(value) === true;

export function writtenJson(text: string): unknown {
	const keep = RAW_JSON.rawJSON;
	if (typeof keep !== "function") return null;
	try {
		const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
		return JSON.parse(body, (_key: string, value: unknown, context?: { source?: unknown }) =>
			typeof value === "number" && !Number.isSafeInteger(value) && typeof context?.source === "string" && /^-?\d+$/.test(context.source)
				? keep(context.source)
				: value);
	} catch {
		return null;
	}
}

function ownCopy(from: Record<string, unknown>): Record<string, unknown> {
	const out = Object.create(Object.getPrototypeOf(from) as object | null) as Record<string, unknown>;
	for (const key of Object.keys(from)) Object.defineProperty(out, key, { value: from[key], enumerable: true, writable: true, configurable: true });
	return out;
}

function copyChanged<T>(value: T, change: (part: unknown, key: string) => unknown): T {
	if (!value || typeof value !== "object" || isWritten(value)) return value;
	const from = value as Record<string, unknown>;
	let out: Record<string, unknown> | null = null;
	for (const key of Object.keys(from)) {
		const next = change(from[key], key);
		if (next === from[key]) continue;
		out ??= Array.isArray(from) ? ([...(from as unknown[])] as unknown as Record<string, unknown>) : ownCopy(from);
		Object.defineProperty(out, key, { value: next, enumerable: true, writable: true, configurable: true });
	}
	return (out ?? value) as T;
}

export function withWrittenNumbers<T>(value: T, written: unknown): T {
	if (typeof value === "number") return (isWritten(written) && Number(written.rawJSON) === value ? written : value) as T;
	if (!written || typeof written !== "object" || Array.isArray(value) !== Array.isArray(written)) return value;
	const at = written as Record<string, unknown>;
	return copyChanged(value, (part, key) => (Object.hasOwn(at, key) ? withWrittenNumbers(part, at[key]) : part));
}

export function withPlainNumbers<T>(value: T): T {
	if (isWritten(value)) return Number(value.rawJSON) as T;
	return copyChanged(value, (part) => withPlainNumbers(part));
}

export function withWrittenFields(page: PageData, written: unknown): PageData {
	if (!written || typeof written !== "object" || Array.isArray(written)) return page;
	const file = written as Record<string, unknown>;
	const unknownTop = withWrittenNumbers(page.unknownTop, file);
	let pdfLinks = page.pdfLinks;
	if (pdfLinks?.length && Array.isArray(file.pdfLinks)) {
		const byId = new Map<string, unknown>();
		for (const item of file.pdfLinks as unknown[]) {
			const id = item && typeof item === "object" ? (item as { id?: unknown }).id : undefined;
			if (typeof id === "string" && !byId.has(id)) byId.set(id, item);
		}
		pdfLinks = copyChanged(pdfLinks, (link) => withWrittenNumbers(link, byId.get((link as PdfLinkData).id)));
	}
	if (unknownTop === page.unknownTop && pdfLinks === page.pdfLinks) return page;
	const out: PageData = { ...page, unknownTop };
	if (pdfLinks !== page.pdfLinks) out.pdfLinks = pdfLinks;
	return out;
}

export function holdsWrittenNumbers(value: unknown): boolean {
	if (isWritten(value)) return true;
	if (!value || typeof value !== "object") return false;
	return Object.values(value as Record<string, unknown>).some(holdsWrittenNumbers);
}
