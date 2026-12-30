import { computeBBox, InkStroke, newStrokeId } from "../ink/Stroke";
import { emptyPage, MAX_WIDTH, packPointsV2, parsePage, serializePage } from "../model/PageData";
import { scaleStroke } from "../objects/Selection";

const PASTE_STAGGER_PX = 16;

const CUT_KEY = "handwriting-ink-cut";
export const CUT_KEEP_MAX_CHARS = 512 * 1024;
const CUT_COMPACT_MAX_CHARS = 2_300_000;

export interface InkClipboardStore {
	load(key: string): unknown;
	save(key: string, value: unknown): void;
}
let store: InkClipboardStore | null = null;

export type InkSource = "note" | "pdf";

let held: InkStroke[] = [];
let heldFrom: InkSource | null = null;
let sourcePath: string | null = null;
let sourceFontRefPx: number | null = null;
let sourceFile: string | null = null;
const pastesInto = new Map<string, number>();
const pastesIntoFile = new Map<string, number>();
let token: string | null = null;

const MARKER_PREFIX = "handwriting-ink/v1 ";

export function inkClipboardMarker(): string | null {
	if (held.length === 0 || token === null) return null;
	const plural = held.length === 1 ? "" : "s";
	return `${MARKER_PREFIX}${token} (${held.length} stroke${plural})`;
}

export function markerToken(text: string): string | null {
	const line = text.trim();
	if (!line.startsWith(MARKER_PREFIX)) return null;
	const tok = line.slice(MARKER_PREFIX.length).trim().split(" ")[0] ?? "";
	return tok === "" ? null : tok;
}

export function markerIsCurrent(text: string): boolean {
	const tok = markerToken(text);
	return tok !== null && token !== null && tok === token && held.length > 0;
}

const clone = ({ lineAnchor: _line, ...s }: InkStroke): InkStroke => ({
	...s,
	points: s.points.map((p) => ({ ...p })),
	bbox: { ...s.bbox },
});

export function copyInk(
	strokes: readonly InkStroke[],
	fromPath: string,
	fromFontRefPx: number | null = null,
	from: InkSource = "note",
	fromFile: string | null = null
): number {
	if (strokes.length === 0) return 0;
	clearKept();
	held = strokes.map(clone);
	heldFrom = from;
	sourcePath = fromPath;
	sourceFile = fromFile;
	sourceFontRefPx = fromFontRefPx;
	pastesInto.clear();
	pastesIntoFile.clear();
	token = newStrokeId();
	return held.length;
}

export function clipboardSize(): number {
	return held.length;
}

export function inkCopiedFrom(): InkSource | null {
	return held.length === 0 ? null : heldFrom;
}

export function pasteInk(intoPath: string, intoFontRefPx: number | null = null, intoFile: string | null = null): InkStroke[] {
	if (held.length === 0) return [];
	const k =
		sourceFontRefPx !== null && intoFontRefPx !== null && sourceFontRefPx !== intoFontRefPx
			? intoFontRefPx / sourceFontRefPx
			: 1;
	const n = Math.max(pastesInto.get(intoPath) ?? 0, intoFile === null ? 0 : pastesIntoFile.get(intoFile) ?? 0) + 1;
	pastesInto.set(intoPath, n);
	if (intoFile !== null) pastesIntoFile.set(intoFile, n);
	const intoSource = intoPath === sourcePath || (intoFile !== null && intoFile === sourceFile);
	const dx = PASTE_STAGGER_PX * (intoSource ? n : n - 1);
	return held.map((s) => {
		const c = clone(s);
		c.id = newStrokeId();
		if (k !== 1) {
			scaleStroke(c, k);
			if (c.width > MAX_WIDTH) {
				c.width = MAX_WIDTH;
				c.bbox = computeBBox(c.points, MAX_WIDTH * 2);
			}
		}
		if (dx !== 0) {
			for (const p of c.points) {
				p.x += dx;
				p.y += dx;
			}
			c.bbox.x += dx;
			c.bbox.y += dx;
		}
		return c;
	});
}

function clearKept(): void {
	if (store === null) return;
	try {
		store.save(CUT_KEY, null);
	} catch {
		/* empty */
	}
}

export function keepCutOnDevice(): boolean {
	if (store === null) return true;
	if (held.length === 0) return false;
	return keepRecord(store, plainRecord) || keepRecord(store, compactRecord);
}

function keepRecord(into: InkClipboardStore, make: () => unknown): boolean {
	if (token === null) return false;
	try {
		const record = make();
		if (record === null) return false;
		into.save(CUT_KEY, record);
		const back = into.load(CUT_KEY);
		if (typeof back === "string" ? back.includes(token) : (back as { token?: unknown } | null)?.token === token) return true;
	} catch {
		/* empty */
	}
	clearKept();
	return false;
}

function plainRecord(): unknown {
	if (held.reduce((n, s) => n + s.points.length, 0) * 8 > CUT_KEEP_MAX_CHARS) return null;
	const page = serializePage({ ...emptyPage("ink-cut"), strokes: held });
	const record = JSON.stringify({ v: 1, token, from: heldFrom, sourcePath, sourceFile, sourceFontRefPx, page });
	return record.length > CUT_KEEP_MAX_CHARS ? null : (JSON.parse(record) as unknown);
}

function compactRecord(): unknown {
	const out = new ByteList();
	const head = new TextEncoder().encode(serializePage({ ...emptyPage("ink-cut"), strokes: held.map((s) => ({ ...s, points: [] })) }));
	out.int(head.length);
	for (const b of head) out.byte(b);
	for (const s of held) {
		const steps = packPointsV2(s.points);
		out.int(steps.length);
		for (const n of steps) out.int(n);
	}
	const page = packBytes(out.bytes());
	if (page.length > CUT_COMPACT_MAX_CHARS) return null;
	return { v: 2, token, from: heldFrom, sourcePath, sourceFile, sourceFontRefPx, size: out.length, page };
}

function compactPage(packed: string, size: unknown): string | null {
	const bytes = unpackBytes(packed, size);
	if (bytes === null) return null;
	let at = 0;
	const int = (): number => {
		let z = 0;
		for (let unit = 1; unit <= 2 ** 49; unit *= 128) {
			const b = bytes[at++];
			if (b === undefined) break;
			z += (b & 127) * unit;
			if (b < 128) return z % 2 === 0 ? z / 2 : -(z + 1) / 2;
		}
		throw new RangeError();
	};
	try {
		const headEnd = int() + at;
		const page = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(at, headEnd))) as { strokes: Record<string, unknown>[] };
		at = headEnd;
		for (const s of page.strokes) {
			const steps: number[] = [];
			for (let left = int(); left > 0; left--) steps.push(int());
			delete s.pts;
			s.ptsd = steps;
		}
		return at === bytes.length ? JSON.stringify(page) : null;
	} catch {
		return null;
	}
}

class ByteList {
	length = 0;
	private buf = new Uint8Array(1 << 16);

	byte(b: number): void {
		if (this.length === this.buf.length) {
			const more = new Uint8Array(this.buf.length * 2);
			more.set(this.buf);
			this.buf = more;
		}
		this.buf[this.length++] = b;
	}

	int(n: number): void {
		if (!Number.isSafeInteger(n * 2)) throw new RangeError();
		let z = n < 0 ? -2 * n - 1 : 2 * n;
		for (; z >= 128; z = Math.floor(z / 128)) this.byte((z % 128) + 128);
		this.byte(z);
	}

	bytes(): Uint8Array {
		return this.buf.subarray(0, this.length);
	}
}

const PACK_FROM = 32;

function packBytes(bytes: Uint8Array): string {
	const codes = new Uint16Array(Math.ceil((bytes.length * 8) / 15));
	let bits = 0, rest = 0, at = 0;
	for (const b of bytes) {
		rest = (rest << 8) | b;
		bits += 8;
		if (bits < 15) continue;
		bits -= 15;
		codes[at++] = (rest >> bits) + PACK_FROM;
		rest &= (1 << bits) - 1;
	}
	if (bits > 0) codes[at] = (rest << (15 - bits)) + PACK_FROM;
	const parts: string[] = [];
	for (let i = 0; i < codes.length; i += 8192) parts.push(String.fromCharCode(...codes.subarray(i, i + 8192)));
	return parts.join("");
}

function unpackBytes(text: string, size: unknown): Uint8Array | null {
	if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0 || text.length !== Math.ceil((size * 8) / 15)) return null;
	const out = new Uint8Array(size);
	let bits = 0, rest = 0, at = 0;
	for (let i = 0; i < text.length; i++) {
		const v = text.charCodeAt(i) - PACK_FROM;
		if (v < 0 || v > 32767) return null;
		rest = (rest << 15) | v;
		bits += 15;
		while (bits >= 8 && at < size) {
			bits -= 8;
			out[at++] = rest >> bits;
			rest &= (1 << bits) - 1;
		}
	}
	return out;
}

export function setInkClipboardStore(next: InkClipboardStore | null): void {
	store = next;
	if (next === null || held.length > 0) return;
	let raw: unknown;
	try {
		raw = next.load(CUT_KEY);
	} catch {
		return;
	}
	if (raw === null || raw === undefined) return;
	if (!restoreKept(raw)) clearKept();
}

function restoreKept(raw: unknown): boolean {
	let rec: unknown = raw;
	if (typeof rec === "string") {
		try {
			rec = JSON.parse(rec) as unknown;
		} catch {
			return false;
		}
	}
	if (rec === null || typeof rec !== "object" || Array.isArray(rec)) return false;
	const r = rec as Record<string, unknown>;
	if (r.v !== 1 && r.v !== 2) return false;
	if (typeof r.token !== "string" || r.token === "") return false;
	if (r.from !== "note" && r.from !== "pdf") return false;
	if (typeof r.sourcePath !== "string") return false;
	if (r.sourceFile !== null && typeof r.sourceFile !== "string") return false;
	const font = r.sourceFontRefPx;
	if (font !== null && (typeof font !== "number" || !Number.isFinite(font) || font <= 0)) return false;
	if (typeof r.page !== "string") return false;
	const page = r.v === 2 ? compactPage(r.page, r.size) : r.page;
	if (page === null) return false;
	try {
		const strokes = (JSON.parse(page) as { strokes?: unknown }).strokes;
		if (!Array.isArray(strokes) || strokes.length === 0) return false;
		for (const s of strokes) {
			const w = (s as { width?: unknown } | null)?.width;
			if (typeof w !== "number" || !Number.isFinite(w) || w <= 0) return false;
		}
	} catch {
		return false;
	}
	const parsed = parsePage(page, "ink-cut");
	if (parsed.recovered || parsed.damaged || parsed.futureVersion !== undefined) return false;
	if (parsed.data.strokes.length === 0) return false;
	held = parsed.data.strokes.map(clone);
	heldFrom = r.from;
	sourcePath = r.sourcePath;
	sourceFile = r.sourceFile;
	sourceFontRefPx = font;
	pastesInto.clear();
	pastesIntoFile.clear();
	token = r.token;
	return true;
}

export function clearInkClipboard(): void {
	clearKept();
	held = [];
	heldFrom = null;
	sourcePath = null;
	sourceFile = null;
	sourceFontRefPx = null;
	pastesInto.clear();
	pastesIntoFile.clear();
	token = null;
}
