import { InkPoint, InkStroke, KEPT_ANCHORS_MAX, KeptAnchor, LineAnchor, isStrokeGen, settleLineAnchors } from "../ink/Stroke";
import { strokeRev } from "../ink/StrokeRev";
import { validColumnRef } from "../ink/ColumnRef";
import { isOpaqueAttachment, NOTE_LINK, type AttachmentData } from "../inline/InkAttachments";
import { describeDecodeLoss, emptyDecodeLoss, migratePageData, onlyUnknownPointKeys, wasLossy } from "./PageMigrate";
export { migratePageData, type DecodeLoss } from "./PageMigrate";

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

export interface PdfLinkData {
	id: string;
	page: number;
	strokeIds: string[];
	target: { path: string };
}

export interface PageData {
	schemaVersion: number;
	pageId: string;
	surface?: "inline" | "pdf" | "slides" | "canvas-board" | "block";
	coordSpace?: string;
	pdfPaths?: string[];
	boardPaths?: string[];
	gone?: { id: string; form: string; n: number; live: boolean }[];
	deck?: { width: number; height: number };
	blockBox?: { width: number; height: number; madeWidth?: number; strip?: number; locked?: true };
	slides?: { index: number; hash: string }[];
	fontRefPx?: number;
	columnRefPx?: number;
	noteCanvas?: boolean;
	notePaper?: NotePaperKind;
	textBoxes: TextBoxData[];
	attachments?: AttachmentData[];
	pdfLinks?: PdfLinkData[];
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
	onlyUnknownPointKeys?: boolean;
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

export const NOTE_PAPER_KINDS = ["none", "lines", "grid", "dots"] as const;
export type NotePaperKind = (typeof NOTE_PAPER_KINDS)[number];

export const KNOWN_TOP = new Set([
	"schemaVersion",
	"pageId",
	"surface",
	"coordSpace",
	"pdfPaths",
	"boardPaths",
	"deck",
	"slides",
	"fontRefPx",
	"columnRefPx",
	"noteCanvas",
	"notePaper",
	"textBoxes",
	"attachments",
	"images",
	"strokes",
]);
export const KNOWN_BOX = new Set(["id", "x", "y", "width", "z"]);
export const KNOWN_IMAGE = new Set(["id", "x", "y", "width", "height", "z"]);
export const KNOWN_STROKE = new Set(["id", "tool", "color", "width", "createdAt", "device", "widthMode", "pts",
	"ptsd", "points", "page", "pressureProfile", "pressureSensitivity", "gen", "lineAnchor"]);

export function unknownKeys(raw: Record<string, unknown>, known: Set<string>): Record<string, unknown> {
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

export function unpackPoints(flat: unknown, loss?: PointLoss): InkPoint[] {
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

export function num(v: unknown): number | undefined {
	return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

export function coord(v: unknown): number | undefined {
	const n = num(v);
	return n !== undefined && n >= -MAX_COORD && n <= MAX_COORD ? n : undefined;
}

export function str(v: unknown): string | undefined {
	return typeof v === "string" ? v : undefined;
}

export function nonEmptyStr(v: unknown): string | undefined {
	return typeof v === "string" && v !== "" ? v : undefined;
}

export function serializePage(page: PageData, version: number = SCHEMA_VERSION): string {
	settleLineAnchors();
	return JSON.stringify(pageRecord(page, version, page.strokes.map((s) => strokeRecord(page, s, version))));
}

export function savedInList(text: string, s: InkStroke): boolean {
	const record = JSON.stringify(strokeRecord(emptyPage(""), s, SCHEMA_VERSION));
	const last = text.length - 2;
	for (let at = text.indexOf(record); at >= 0; at = text.indexOf(record, at + 1)) {
		let i = at + record.length, open = 0, quoted = false;
		for (; i < last && open >= 0; i++) {
			const c = text[i];
			if (quoted) {
				if (c === "\\") i++;
				else if (c === '"') quoted = false;
			} else if (c === '"') quoted = true;
			else if (c === "[" || c === "{") open++;
			else if (c === "]" || c === "}") open--;
		}
		if (i === last && open === 0 && text.endsWith("]}")) return true;
	}
	return false;
}

function pageRecord(page: PageData, version: number, strokes: unknown): Record<string, unknown> {
	return withUnknown(
		{
			schemaVersion: version,
			pageId: page.pageId,
			...(page.surface ? { surface: page.surface } : {}),
			...(page.coordSpace ? { coordSpace: page.coordSpace } : {}),
			...(page.pdfPaths ? { pdfPaths: page.pdfPaths } : {}),
			...(page.surface === "pdf" && page.pdfLinks && !Object.hasOwn(page.unknownTop, "pdfLinks")
				? { pdfLinks: page.pdfLinks } : {}),
			...(page.boardPaths ? { boardPaths: page.boardPaths } : {}),
			...(page.surface === "canvas-board" && page.gone?.length ? { gone: page.gone } : {}),
			...(page.deck
				? {
						deck: {
							width: round(page.deck.width, 2),
							height: round(page.deck.height, 2),
						},
					}
				: {}),
			...(page.surface === "block" && page.blockBox
				? {
						blockBox: {
							width: round(page.blockBox.width, 2),
							height: round(page.blockBox.height, 2),
							...(page.blockBox.madeWidth !== undefined && round(page.blockBox.madeWidth, 2) !== round(page.blockBox.width, 2)
								? { madeWidth: round(page.blockBox.madeWidth, 2) }
								: {}),
							...(page.blockBox.strip !== undefined && round(page.blockBox.strip, 2) > 0 ? { strip: round(page.blockBox.strip, 2) } : {}),
							...(page.blockBox.locked === true ? { locked: true } : {}),
						},
					}
				: {}),
			...(page.slides
				? { slides: page.slides.map((s) => ({ index: s.index, hash: s.hash })) }
				: {}),
			...(typeof page.fontRefPx === "number" && Number.isFinite(page.fontRefPx) && page.fontRefPx > 0
				? { fontRefPx: page.fontRefPx }
				: {}),
			...(validColumnRef(page.columnRefPx) ? { columnRefPx: page.columnRefPx } : {}),
			...(typeof page.noteCanvas === "boolean" ? { noteCanvas: page.noteCanvas } : {}),
			...(page.notePaper !== undefined && NOTE_PAPER_KINDS.includes(page.notePaper)
				? { notePaper: page.notePaper }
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
			...(page.attachments?.length ? { attachments: page.attachments.map((a) => attachmentRecord(page, a)) } : {}),
			images: page.images.map((im) =>
				withUnknown(
					{
						id: im.id,
						x: im.x,
						y: im.y,
						width: round(im.width, 2),
						height: round(im.height, 2),
						z: im.z,
					},
					page.unknownByObject[im.id]
				)
			),
			strokes,
		},
		page.unknownTop
	);
}

function attachmentRecord(page: PageData, a: AttachmentData): Record<string, unknown> {
	if (isOpaqueAttachment(a)) return a.raw;
	const precision = a.id.startsWith("att-picture-line-") ? 3 : 2;
	return withUnknown(
		{
			v: a.v,
			id: a.id,
			strokeIds: a.strokeIds,
			target: { kind: a.target.kind, from: a.target.from, to: a.target.to, text: a.target.text, before: a.target.before, after: a.target.after },
			ref: { x: round(a.ref.x, precision), y: round(a.ref.y, precision) },
			layout: { width: round(a.layout.width, 2), font: round(a.layout.font, 2) },
			probe: { id: a.probe.id, x: round(a.probe.x, 2), y: round(a.probe.y, 2) },
			...(a.shown ? { shown: { dx: round(a.shown.dx, precision), dy: round(a.shown.dy, precision) } } : {}),
			...(a[NOTE_LINK] === 1 ? { [NOTE_LINK]: 1 } : {}),
		},
		page.unknownByObject[a.id]
	);
}

function strokeRecord(page: PageData, s: InkStroke, version: number): Record<string, unknown> {
	return withUnknown(
		{
			id: s.id,
			...(s.tool === "pen" && page.unknownByObject[s.id]?.tool !== undefined ? {} : { tool: s.tool }),
			color: s.color,
			width: round(s.width, 3),
			createdAt: s.createdAt,
			...(s.device === "mouse" ? { device: s.device } : {}),
			...(s.widthMode === "uniform" ? { widthMode: s.widthMode } : {}),
			...(s.pressureProfile === "exp7" ? { pressureProfile: s.pressureProfile } : {}),
			...(s.pressureSensitivity === "on" || s.pressureSensitivity === "off"
				? { pressureSensitivity: s.pressureSensitivity }
				: {}),
			...(isStrokeGen(s.gen) ? { gen: s.gen } : {}),
			...(typeof s.page === "number" ? { page: s.page } : {}),
			...(s.lineAnchor ? { lineAnchor: lineAnchorRecord(s.lineAnchor) } : {}),
			...(version >= 2
				? { ptsd: packPointsV2(s.points) }
				: { pts: packPoints(s.points) }),
		},
		page.unknownByObject[s.id]
	);
}

const lineAnchorExtras = new WeakMap<LineAnchor, Record<string, unknown>>();
const LINE_ANCHOR_KEYS = new Set(["line", "top", "y", "key", "width", "fontPx"]);

function lineAnchorRecord(a: LineAnchor): Record<string, unknown> {
	const record: Record<string, unknown> = { line: a.line, top: round(a.top, 3), y: round(a.y, 2), key: a.key, width: a.width, fontPx: round(a.fontPx, 3) };
	if (a.above !== undefined) record.above = a.above;
	if (a.kept && a.kept.length > 0) record.kept = a.kept.map((e) => ({ line: e.line, top: round(e.top, 3), y: round(e.y, 2), key: e.key, width: e.width, fontPx: round(e.fontPx, 3), above: e.above }));
	const extra = lineAnchorExtras.get(a);
	if (extra) for (const k in extra) if (!LINE_ANCHOR_KEYS.has(k) && !(k === "above" && a.above !== undefined) && !(k === "kept" && record.kept !== undefined)) record[k] = extra[k];
	return record;
}

function readKeptAnchors(v: unknown): KeptAnchor[] | undefined {
	if (!Array.isArray(v) || v.length === 0 || v.length > KEPT_ANCHORS_MAX) return undefined;
	const out: KeptAnchor[] = [];
	for (const o of v) {
		if (o && typeof o === "object" && (o as Record<string, unknown>).kept !== undefined) return undefined;
		const e = readLineAnchor(o);
		if (!e || e.above === undefined || e.kept !== undefined || lineAnchorExtras.has(e)) return undefined;
		out.push({ line: e.line, top: e.top, y: e.y, key: e.key, width: e.width, fontPx: e.fontPx, above: e.above });
	}
	return out;
}

export function readLineAnchor(v: unknown): LineAnchor | undefined {
	if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
	const o = v as Record<string, unknown>;
	const line = num(o.line), top = num(o.top), y = num(o.y), key = num(o.key), width = num(o.width), fontPx = num(o.fontPx);
	if (line === undefined || !Number.isInteger(line) || line < 1) return undefined;
	if (top === undefined || y === undefined || Math.abs(top) > MAX_COORD || Math.abs(y) > MAX_COORD) return undefined;
	if (key === undefined || !Number.isInteger(key) || key < 0 || key > 0xffffffff) return undefined;
	if (width === undefined || !(width > 0) || fontPx === undefined || !(fontPx > 0)) return undefined;
	const anchor: LineAnchor = { line, top, y, key, width, fontPx };
	const above = num(o.above);
	if (above !== undefined && Number.isInteger(above) && above >= 0 && above <= 0xffffffff) anchor.above = above;
	const kept = o.kept === undefined ? undefined : readKeptAnchors(o.kept);
	if (kept) anchor.kept = kept;
	let extra: Record<string, unknown> | null = null;
	for (const k in o) if (!LINE_ANCHOR_KEYS.has(k) && !(k === "above" && anchor.above !== undefined) && !(k === "kept" && anchor.kept !== undefined)) (extra ??= {})[k] = o[k];
	if (extra) lineAnchorExtras.set(anchor, extra);
	return anchor;
}

export const SAVE_SLICE_MS = 4;

const STROKES_MARK = "\u0000handwriting strokes\u0000";
const STROKES_MARK_JSON = JSON.stringify(STROKES_MARK);

export async function serializePageSliced(
	page: PageData,
	pause: () => Promise<void>,
	version: number = SCHEMA_VERSION,
	sliceMs: number = SAVE_SLICE_MS
): Promise<string> {
	return (await serializePageSlicedStamped(page, pause, () => NO_STAMP, version, sliceMs)).text;
}

export interface TextStamp {
	push(part: string): void;
	end(): string;
}

const NO_STAMP: TextStamp = { push: () => {}, end: () => "" };

export async function serializePageSlicedStamped(
	page: PageData,
	pause: () => Promise<void>,
	begin: () => TextStamp,
	version: number = SCHEMA_VERSION,
	sliceMs: number = SAVE_SLICE_MS
): Promise<{ text: string; stamp: string }> {
	const whole = (text: string): { text: string; stamp: string } => {
		const stamp = begin();
		stamp.push(text);
		return { text, stamp: stamp.end() };
	};
	for (let pass = 0; pass < 2; pass++) {
		const strokes = page.strokes.slice();
		const revs = strokes.map(strokeRev);
		const head = JSON.stringify(pageRecord(page, version, STROKES_MARK));
		const at = head.indexOf(STROKES_MARK_JSON);
		if (at < 0 || head.indexOf(STROKES_MARK_JSON, at + 1) >= 0) return whole(serializePage(page, version));
		const stamp = begin();
		const parts: string[] = [];
		const add = (part: string): void => {
			parts.push(part);
			stamp.push(part);
		};
		add(head.slice(0, at));
		add("[");
		settleLineAnchors();
		let since = performance.now();
		for (let i = 0; i < strokes.length; i++) {
			if (performance.now() - since >= sliceMs) {
				await pause();
				settleLineAnchors();
				since = performance.now();
			}
			if (i > 0) add(",");
			add(JSON.stringify(strokeRecord(page, strokes[i]!, version)));
		}
		add("]");
		add(head.slice(at + STROKES_MARK_JSON.length));
		if (strokes.every((s, i) => strokeRev(s) === revs[i])) return { text: parts.join(""), stamp: stamp.end() };
		await pause();
	}
	return whole(serializePage(page, version));
}

export function parsePage(json: string, fallbackPageId: string): ParseResult {
	try {
		const raw: unknown = JSON.parse(json.startsWith("\uFEFF") ? json.slice(1) : json);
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
			return {
				data,
				recovered: false,
				damaged: true,
				problem: describeDecodeLoss(loss),
				...(onlyUnknownPointKeys(loss) ? { onlyUnknownPointKeys: true } : {}),
			};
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
