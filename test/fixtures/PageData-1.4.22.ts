// @ts-nocheck
import { InkPoint, InkStroke, InkTool, computeBBox } from "../../src/ink/Stroke";

export const SCHEMA_VERSION = 1;

export const READ_SCHEMA_VERSION = 2;

export const MAX_COORD = 1e7;

export const MAX_WIDTH = 1e3;

export interface TextBoxData {
	id: string;
	x: number;
	y: number;
	width: number;
	z: number;
}

export interface ImageData {
	id: string;
	x: number;
	y: number;
	width: number;
	height: number;
	z: number;
}

export interface PageData {
	schemaVersion: number;
	pageId: string;
	surface?: "inline" | "pdf" | "slides";
	coordSpace?: string;
	pdfPaths?: string[];
	deck?: { width: number; height: number };
	slides?: { index: number; hash: string }[];
	fontRefPx?: number;
	textBoxes: TextBoxData[];
	images: ImageData[];
	strokes: InkStroke[];
	unknownTop: Record<string, unknown>;
	unknownByObject: Record<string, Record<string, unknown>>;
}

export interface ParseResult {
	data: PageData;
	recovered: boolean;
	fromInkTrash?: boolean;
	damaged?: boolean;
	problem?: string;
	damagedPath?: string;
	damagedKeptAs?: string;
	futureVersion?: number;
}

export function newId(prefix: string): string {
	try {
		return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
	} catch {
		return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
	}
}

export function newPageId(): string {
	try {
		return crypto.randomUUID();
	} catch {
		return `page-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
	}
}

const SAFE_PAGE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function isSafePageId(id: unknown): id is string {
	return typeof id === "string" && SAFE_PAGE_ID.test(id) && !id.includes("..");
}

export function emptyPage(pageId: string): PageData {
	return {
		schemaVersion: SCHEMA_VERSION,
		pageId,
		textBoxes: [],
		images: [],
		strokes: [],
		unknownTop: Object.create(null) as Record<string, unknown>,
		unknownByObject: Object.create(null) as Record<string, Record<string, unknown>>,
	};
}

const KNOWN_TOP = new Set([
	"schemaVersion",
	"pageId",
	"surface",
	"coordSpace",
	"pdfPaths",
	"deck",
	"slides",
	"fontRefPx",
	"textBoxes",
	"images",
	"strokes",
]);
const KNOWN_BOX = new Set(["id", "x", "y", "width", "z"]);
const KNOWN_IMAGE = new Set(["id", "x", "y", "width", "height", "z"]);
const KNOWN_STROKE = new Set(["id", "tool", "color", "width", "createdAt", "device", "widthMode", "pts",
	"ptsd", "points", "page", "pressureProfile"]);

function unknownKeys(raw: Record<string, unknown>, known: Set<string>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(raw)) {
		if (!known.has(k)) out[k] = v;
	}
	return out;
}

function withUnknown(
	base: Record<string, unknown>,
	unknown: Record<string, unknown> | undefined
): Record<string, unknown> {
	if (!unknown || Object.keys(unknown).length === 0) return base;
	return { ...unknown, ...base };
}

function packPoints(points: InkPoint[]): number[] {
	const out: number[] = [];
	for (const p of points) {
		out.push(round(p.x, 2), round(p.y, 2), round(p.pressure, 3), Math.round(p.t));
	}
	return out;
}

export function packPointsV2(points: InkPoint[]): number[] {
	const out: number[] = [];
	let px = 0;
	let py = 0;
	let pp = 0;
	let pt = 0;
	for (const p of points) {
		const x = Math.round(p.x * 100);
		const y = Math.round(p.y * 100);
		const pr = Math.round(p.pressure * 1000);
		const t = Math.round(p.t);
		out.push(x - px, y - py, pr - pp, t - pt);
		px = x;
		py = y;
		pp = pr;
		pt = t;
	}
	return out;
}

export function unpackPointsV2(flat: unknown, loss?: PointLoss): InkPoint[] {
	if (!Array.isArray(flat)) return [];
	const out: InkPoint[] = [];
	let x = 0;
	let y = 0;
	let pr = 0;
	let t = 0;
	for (let i = 0; i + 3 < flat.length; i += 4) {
		const dx = num(flat[i]);
		const dy = num(flat[i + 1]);
		const dp = num(flat[i + 2]);
		const dt = num(flat[i + 3]);
		if (dx === undefined || dy === undefined || dp === undefined || dt === undefined) break;
		x += dx;
		y += dy;
		pr += dp;
		t += dt;
		const px = x / 100;
		const py = y / 100;
		if (px < -MAX_COORD || px > MAX_COORD || py < -MAX_COORD || py > MAX_COORD) continue;
		out.push({ x: px, y: py, pressure: pr / 1000, t });
	}
	notePointLoss(flat, out.length, loss);
	return out;
}

function unpackPoints(flat: unknown, loss?: PointLoss): InkPoint[] {
	if (!Array.isArray(flat)) return [];
	const out: InkPoint[] = [];
	for (let i = 0; i + 3 < flat.length; i += 4) {
		const x = coord(flat[i]);
		const y = coord(flat[i + 1]);
		const pressure = num(flat[i + 2]);
		const t = num(flat[i + 3]);
		if (x === undefined || y === undefined) continue;
		out.push({
			x,
			y,
			pressure: pressure === undefined ? 0.5 : pressure,
			t: t === undefined ? 0 : t,
		});
	}
	notePointLoss(flat, out.length, loss);
	return out;
}

export interface PointLoss {
	lost: boolean;
}

function notePointLoss(flat: unknown[], decoded: number, loss?: PointLoss): void {
	if (!loss || flat.length === 0) return;
	if (decoded < Math.floor(flat.length / 4) || flat.length % 4 !== 0) loss.lost = true;
}

function round(n: number, places: number): number {
	const f = 10 ** places;
	return Math.round(n * f) / f;
}

function num(v: unknown): number | undefined {
	return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function coord(v: unknown): number | undefined {
	const n = num(v);
	return n !== undefined && n >= -MAX_COORD && n <= MAX_COORD ? n : undefined;
}

function str(v: unknown): string | undefined {
	return typeof v === "string" ? v : undefined;
}

function nonEmptyStr(v: unknown): string | undefined {
	return typeof v === "string" && v !== "" ? v : undefined;
}

export function serializePage(page: PageData, version: number = SCHEMA_VERSION): string {
	return JSON.stringify(
		withUnknown(
			{
				schemaVersion: version,
				pageId: page.pageId,
				...(page.surface ? { surface: page.surface } : {}),
				...(page.coordSpace ? { coordSpace: page.coordSpace } : {}),
				...(page.pdfPaths ? { pdfPaths: page.pdfPaths } : {}),
				...(page.deck
					? {
							deck: {
								width: round(page.deck.width, 2),
								height: round(page.deck.height, 2),
							},
						}
					: {}),
				...(page.slides
					? { slides: page.slides.map((s) => ({ index: s.index, hash: s.hash })) }
					: {}),
				...(typeof page.fontRefPx === "number" && Number.isFinite(page.fontRefPx) && page.fontRefPx > 0
					? { fontRefPx: page.fontRefPx }
					: {}),
				textBoxes: page.textBoxes.map((b) =>
					withUnknown(
						{
							id: b.id,
							x: round(b.x, 2),
							y: round(b.y, 2),
							width: round(b.width, 2),
							z: b.z,
						},
						page.unknownByObject[b.id]
					)
				),
				images: page.images.map((im) =>
					withUnknown(
						{
							id: im.id,
							x: round(im.x, 2),
							y: round(im.y, 2),
							width: round(im.width, 2),
							height: round(im.height, 2),
							z: im.z,
						},
						page.unknownByObject[im.id]
					)
				),
			strokes: page.strokes.map((s) =>
					withUnknown(
						{
							id: s.id,
							tool: s.tool,
							color: s.color,
							width: round(s.width, 3),
							createdAt: s.createdAt,
							...(s.device === "mouse" ? { device: s.device } : {}),
							...(s.widthMode === "uniform" ? { widthMode: s.widthMode } : {}),
							...(s.pressureProfile === "exp7" ? { pressureProfile: s.pressureProfile } : {}),
							...(typeof s.page === "number" ? { page: s.page } : {}),
							...(version >= 2
								? { ptsd: packPointsV2(s.points) }
								: { pts: packPoints(s.points) }),
						},
						page.unknownByObject[s.id]
					)
				),
			},
			page.unknownTop
		)
	);
}

export interface DecodeLoss {
	unusableId: number;
	unreadablePoints: number;
	partialPoints: number;
	unreadableBoxes: number;
	unusableBoxes: number;
	unreadableImages: number;
	unusableImages: number;
	unreadableStrokes: number;
	unreadableStrokeList: boolean;
	unreadableBoxList: boolean;
	unreadableImageList: boolean;
}

function emptyDecodeLoss(): DecodeLoss {
	return {
		unusableId: 0,
		unreadablePoints: 0,
		partialPoints: 0,
		unreadableBoxes: 0,
		unusableBoxes: 0,
		unreadableImages: 0,
		unusableImages: 0,
		unreadableStrokes: 0,
		unreadableStrokeList: false,
		unreadableBoxList: false,
		unreadableImageList: false,
	};
}

function wasLossy(loss: DecodeLoss): boolean {
	return (
		loss.unusableId > 0 ||
		loss.unreadablePoints > 0 ||
		loss.partialPoints > 0 ||
		loss.unreadableBoxes > 0 ||
		loss.unusableBoxes > 0 ||
		loss.unreadableImages > 0 ||
		loss.unusableImages > 0 ||
		loss.unreadableStrokes > 0 ||
		loss.unreadableStrokeList ||
		loss.unreadableBoxList ||
		loss.unreadableImageList
	);
}

function describeDecodeLoss(loss: DecodeLoss): string {
	const groups: string[] = [];
	const parts: string[] = [];
	if (loss.unreadableStrokes > 0) parts.push(`${loss.unreadableStrokes} unreadable`);
	if (loss.unusableId > 0) parts.push(`${loss.unusableId} with no usable id`);
	if (loss.unreadablePoints > 0) parts.push(`${loss.unreadablePoints} with unreadable points`);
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
	const lists: string[] = [];
	if (loss.unreadableStrokeList) lists.push("strokes");
	if (loss.unreadableBoxList) lists.push("text boxes");
	if (loss.unreadableImageList) lists.push("images");
	if (lists.length > 0) groups.push(`${lists.join(", ")} not a readable list`);
	return `partly decodable sidecar: ${groups.join("; ")}`;
}

function unreadableList(v: unknown): boolean {
	return v !== undefined && !Array.isArray(v);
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
	if (typeof o.coordSpace === "string" && o.coordSpace !== "") page.coordSpace = o.coordSpace;
	if (o.deck && typeof o.deck === "object") {
		const d = o.deck as Record<string, unknown>;
		const w = coord(d.width);
		const h = coord(d.height);
		if (w !== undefined && h !== undefined && w > 0 && h > 0) page.deck = { width: w, height: h };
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
	if (Array.isArray(o.pdfPaths)) {
		const paths = o.pdfPaths.filter((p): p is string => typeof p === "string" && p !== "");
		if (paths.length > 0) page.pdfPaths = paths;
	}
	page.unknownTop = unknownKeys(o, KNOWN_TOP);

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
		for (const item of o.strokes) {
			if (!item || typeof item !== "object") {
				if (loss) loss.unreadableStrokes++;
				continue;
			}
			const s = item as Record<string, unknown>;
			const id = isSafePageId(s.id) ? s.id : undefined;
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
				continue;
			}
			if (loss && sample.lost) loss.partialPoints++;
			const rawWidth = num(s.width);
			const width =
				rawWidth !== undefined && rawWidth > 0 && rawWidth <= MAX_WIDTH ? rawWidth : 2.2;
			const tool: InkTool = s.tool === "highlighter" ? "highlighter" : "pen";
			page.strokes.push({
				id,
				tool,
				color: str(s.color) ?? "#4b7bec",
				width,
				points,
				bbox: computeBBox(points, width * 2),
				createdAt: num(s.createdAt) ?? Date.now(),
				...(s.device === "mouse" ? { device: "mouse" as const } : {}),
				...(s.widthMode === "uniform" ? { widthMode: "uniform" as const } : {}),
				...(s.pressureProfile === "exp7" ? { pressureProfile: "exp7" as const } : {}),
				...(Number.isInteger(s.page) && (s.page as number) >= 1
					? { page: s.page as number }
					: {}),
			});
			const extra = unknownKeys(s, KNOWN_STROKE);
			if (s.pressureProfile !== undefined && s.pressureProfile !== "exp7") {
				extra.pressureProfile = s.pressureProfile;
			}
			if (Object.keys(extra).length > 0) page.unknownByObject[id] = extra;
		}
	}
	return page;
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

export function parsePage(json: string, fallbackPageId: string): ParseResult {
	try {
		const raw: unknown = JSON.parse(json);
		const declared =
			raw && typeof raw === "object"
				? num((raw as Record<string, unknown>).schemaVersion)
				: undefined;
		const loss = emptyDecodeLoss();
		const data = migratePageData(raw, fallbackPageId, loss);
		if (declared !== undefined && declared > READ_SCHEMA_VERSION) {
			return { data, recovered: false, futureVersion: declared };
		}
		if (wasLossy(loss)) {
			return { data, recovered: false, damaged: true, problem: describeDecodeLoss(loss) };
		}
		return { data, recovered: false };
	} catch (err) {
		return {
			data: emptyPage(fallbackPageId),
			recovered: true,
			damaged: true,
			problem: String(err),
		};
	}
}
