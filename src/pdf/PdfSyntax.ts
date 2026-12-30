import { inflate, unpredict } from "./Flate";
import { tl } from "../i18n/tl";

export type PdfRead<T> = { ok: true; value: T } | { ok: false; reason: string; rowsTouched?: number };

export const ENCRYPTED_REASON = tl("the document is encrypted");
export const XFA_REASON = tl("it's an XFA document");

export function latin1(bytes: Uint8Array): string {
	const CHUNK = 0x8000;
	let out = "";
	for (let i = 0; i < bytes.length; i += CHUNK) {
		out += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
	}
	return out;
}

export function bytesOf(text: string): Uint8Array {
	const out = new Uint8Array(text.length);
	for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
	return out;
}

export interface Source {
	bytes: Uint8Array;
	text: (from: number, to: number) => string;
}

export function sourceOf(input: string | Uint8Array): Source {
	const bytes = typeof input === "string" ? bytesOf(input) : input;
	return {
		bytes,
		text: (from, to) =>
			latin1(bytes.subarray(Math.max(0, Math.min(from, bytes.length)), Math.max(0, Math.min(to, bytes.length)))),
	};
}

const WINDOW = 8192;

export const MAX_XREF_ROWS = 2_000_000;

function windowed<T>(
	src: Source,
	from: number,
	read: (text: string, atEof: boolean) => { value: T } | null
): T | null {
	let size = WINDOW;
	for (;;) {
		const to = Math.min(src.bytes.length, from + size);
		const atEof = to >= src.bytes.length;
		const got = read(src.text(from, to), atEof);
		if (got !== null) return got.value;
		if (atEof) return null;
		size *= 8;
	}
}

function findBytes(bytes: Uint8Array, needle: string, from: number): number {
	const first = needle.charCodeAt(0);
	const n = needle.length;
	outer: for (let i = Math.max(0, from); i + n <= bytes.length; i++) {
		if (bytes[i] !== first) continue;
		for (let j = 1; j < n; j++) if (bytes[i + j] !== needle.charCodeAt(j)) continue outer;
		return i;
	}
	return -1;
}

const WS = " \t\r\n\f\0";
const DELIM = "()<>[]{}/%";

function isWs(c: string): boolean {
	return WS.includes(c);
}

function isRegular(c: string): boolean {
	return !isWs(c) && !DELIM.includes(c);
}

export function skipWs(src: string, i: number): number {
	for (;;) {
		while (i < src.length && isWs(src[i]!)) i++;
		if (src[i] !== "%") return i;
		while (i < src.length && src[i] !== "\n" && src[i] !== "\r") i++;
	}
}

function stringEnd(src: string, i: number): number {
	let depth = 0;
	for (let j = i; j < src.length; j++) {
		const c = src[j]!;
		if (c === "\\") {
			j++;
			continue;
		}
		if (c === "(") depth++;
		else if (c === ")" && --depth === 0) return j + 1;
	}
	return src.length;
}

const HEX = "0123456789abcdefABCDEF";

function hexStringEnd(src: string, i: number): number {
	for (let j = i + 1; j < src.length; j++) {
		const c = src[j]!;
		if (c === ">") return j + 1;
		if (!isWs(c) && !HEX.includes(c)) return -1;
	}
	return -1;
}

function bracketEnd(src: string, i: number, open: string, close: string): number {
	let depth = 0;
	let j = i;
	while (j < src.length) {
		if (src.startsWith(open, j)) {
			depth++;
			j += open.length;
		} else if (src.startsWith(close, j)) {
			j += close.length;
			if (--depth === 0) return j;
		} else if (src[j] === "%") {
			while (j < src.length && src[j] !== "\n" && src[j] !== "\r") j++;
		} else if (src[j] === "(") {
			j = stringEnd(src, j);
		} else if (src[j] === "<") {
			const end = hexStringEnd(src, j);
			j = end < 0 ? j + 1 : end;
		} else {
			j++;
		}
	}
	return src.length;
}

export function valueEnd(src: string, i: number): number {
	const c = src[i];
	if (c === undefined) return i;
	if (c === "(") return stringEnd(src, i);
	if (c === "<" && src[i + 1] === "<") return bracketEnd(src, i, "<<", ">>");
	if (c === "<") {
		const close = src.indexOf(">", i);
		return close < 0 ? src.length : close + 1;
	}
	if (c === "[") return bracketEnd(src, i, "[", "]");
	let j = c === "/" ? i + 1 : i;
	while (j < src.length && isRegular(src[j]!)) j++;
	if (c === "/" || !/^\d+$/.test(src.slice(i, j))) return j;
	const gen = skipWs(src, j);
	let k = gen;
	while (k < src.length && isRegular(src[k]!)) k++;
	if (!/^\d+$/.test(src.slice(gen, k))) return j;
	const r = skipWs(src, k);
	const after = src[r + 1];
	if (src[r] !== "R" || (after !== undefined && isRegular(after))) return j;
	return r + 1;
}

export interface DictSpan {
	key: string;
	start: number;
	end: number;
}

export function dictSpans(dict: string): DictSpan[] {
	const out: DictSpan[] = [];
	if (!dict.startsWith("<<") || !dict.endsWith(">>")) return out;
	const last = dict.length - 2;
	let i = 2;
	for (;;) {
		i = skipWs(dict, i);
		if (i >= last || dict[i] !== "/") return out;
		const keyEnd = valueEnd(dict, i);
		const start = skipWs(dict, keyEnd);
		const end = valueEnd(dict, start);
		if (end <= start) return out;
		out.push({ key: dict.slice(i, keyEnd), start, end });
		i = end;
	}
}

export function dictEntries(dict: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const s of dictSpans(dict)) if (!out.has(s.key)) out.set(s.key, dict.slice(s.start, s.end));
	return out;
}

export function setEntries(dict: string, changes: ReadonlyMap<string, string>): string {
	const spans = dictSpans(dict).filter((s) => changes.has(s.key));
	let out = dict;
	for (const s of [...spans].sort((a, b) => b.start - a.start)) {
		out = out.slice(0, s.start) + changes.get(s.key)! + out.slice(s.end);
	}
	const seen = new Set(spans.map((s) => s.key));
	const added = [...changes].filter(([k]) => !seen.has(k)).map(([k, v]) => `${k} ${v}`);
	if (added.length === 0) return out;
	const head = out.slice(0, out.length - 2).trimEnd();
	let endsInComment = false;
	for (let j = 0; j < head.length; ) {
		if (head[j] === "%") {
			while (j < head.length && head[j] !== "\n" && head[j] !== "\r") j++;
			endsInComment = j === head.length;
		} else {
			j = head[j] === "(" ? stringEnd(head, j) : j + 1;
		}
	}
	return `${head}${endsInComment ? "\n" : " "}${added.join(" ")} >>`;
}

export function asRef(value: string | undefined): number | null {
	if (value === undefined) return null;
	const m = /^(\d+)\s+\d+\s+R$/.exec(value.trim());
	return m ? Number(m[1]) : null;
}

export function numbersIn(value: string): number[] {
	return (value.match(/[+-]?(?:\d+\.?\d*|\.\d+)/g) ?? []).map(Number);
}

export interface Packed {
	stm: number;
	index: number;
}

export interface PdfDoc extends Source {
	offsets: ReadonlyMap<number, number>;
	packed: ReadonlyMap<number, Packed>;
	size: number;
	rootNum: number;
	trailerId: string | null;
	infoRef: string | null;
	startxref: number;
	streamed: boolean;
	unpacked: Map<number, Map<number, string>>;
}

interface XrefSection {
	offsets: Map<number, number>;
	packed: Map<number, Packed>;
	trailer: Map<string, string>;
	streamed: boolean;
}

interface RawStream {
	dict: string;
	data: Uint8Array;
}

function streamAt(src: Source, at: number): RawStream | null {
	const head = windowed<{ dict: string; from: number } | null>(src, at, (text, atEof) => {
		const i = skipWs(text, 0);
		const h = /^(\d+)\s+(\d+)\s+obj/.exec(text.slice(i, i + 48));
		if (h === null) return { value: null };
		const ds = skipWs(text, i + h[0].length);
		const de = valueEnd(text, ds);
		if (de >= text.length && !atEof) return null;
		const dict = text.slice(ds, de);
		if (!dict.startsWith("<<")) return { value: null };
		let k = skipWs(text, de);
		if (k + 8 > text.length && !atEof) return null;
		if (!text.startsWith("stream", k)) return { value: null };
		k += 6;
		if (text[k] === "\r") k++;
		if (text[k] === "\n") k++;
		return { value: { dict, from: at + k } };
	});
	if (head === null) return null;
	const { dict, from } = head;
	const declared = dictEntries(dict).get("/Length");
	let len = declared !== undefined && /^\d+$/.test(declared) ? Number(declared) : -1;
	if (
		len < 0 ||
		from + len > src.bytes.length ||
		!/^\s*endstream/.test(src.text(from + len, from + len + 20))
	) {
		const end = findBytes(src.bytes, "endstream", from);
		if (end < 0) return null;
		len = end - from;
		while (len > 0 && (src.bytes[from + len - 1] === 0x0a || src.bytes[from + len - 1] === 0x0d)) {
			len--;
		}
	}
	return { dict, data: src.bytes.subarray(from, from + len) };
}

function decodeStream(raw: RawStream): Uint8Array | null {
	const d = dictEntries(raw.dict);
	const filter = d.get("/Filter");
	if (filter === undefined) return raw.data;
	const names = filter.match(/\/[A-Za-z0-9]+/g) ?? [];
	if (names.length !== 1 || names[0] !== "/FlateDecode") return null;
	const out = inflate(raw.data);
	if (out === null) return null;
	let parms = d.get("/DecodeParms") ?? d.get("/DecodeParams");
	if (parms !== undefined && parms.startsWith("[")) {
		const inner = parms.indexOf("<<");
		parms = inner < 0 ? undefined : parms.slice(inner, valueEnd(parms, inner));
	}
	if (parms === undefined || !parms.startsWith("<<")) return out;
	const p = dictEntries(parms);
	const predictor = Number(p.get("/Predictor") ?? 1);
	if (predictor <= 1) return out;
	return unpredict(
		out,
		predictor,
		Number(p.get("/Colors") ?? 1),
		Number(p.get("/BitsPerComponent") ?? 8),
		Number(p.get("/Columns") ?? 1)
	);
}

function readXrefStream(src: Source, at: number): PdfRead<XrefSection> {
	const raw = streamAt(src, at);
	if (raw === null) return { ok: false, reason: tl("the cross-reference stream could not be read") };
	const d = dictEntries(raw.dict);
	if (d.get("/Type") !== "/XRef") {
		return { ok: false, reason: tl("the cross-reference offset points at no table") };
	}
	const data = decodeStream(raw);
	if (data === null) {
		return { ok: false, reason: tl("the cross-reference stream could not be decompressed") };
	}
	const w = numbersIn(d.get("/W") ?? "");
	if (w.length < 3) return { ok: false, reason: tl("the cross-reference stream declares no widths") };
	const size = Number(d.get("/Size") ?? 0);
	if (!d.has("/Index") && size > MAX_XREF_ROWS) {
		return { ok: false, reason: tl("the cross-reference stream declares more than {MAX_XREF_ROWS} rows", { MAX_XREF_ROWS }) };
	}
	const index = d.has("/Index") ? numbersIn(d.get("/Index")!) : [0, size];
	const width = w[0]! + w[1]! + w[2]!;
	if (width <= 0) return { ok: false, reason: tl("the cross-reference stream declares no widths") };
	const offsets = new Map<number, number>();
	const packed = new Map<number, Packed>();
	let p = 0;
	let rows = 0;
	const field = (bytes: number): number => {
		let v = 0;
		for (let b = 0; b < bytes; b++) v = v * 256 + data[p++]!;
		return v;
	};
	for (let sub = 0; sub + 1 < index.length; sub += 2) {
		let n = index[sub]!;
		for (let k = 0; k < index[sub + 1]!; k++, n++) {
			if (rows++ >= MAX_XREF_ROWS) {
				return {
					ok: false,
					reason: tl("the cross-reference stream declares more than {MAX_XREF_ROWS} rows", { MAX_XREF_ROWS }),
					rowsTouched: rows,
				};
			}
			if (p + width > data.length) {
				return { ok: false, reason: tl("the cross-reference stream ends mid-row") };
			}
			const type = w[0] === 0 ? 1 : field(w[0]!);
			const a = field(w[1]!);
			const b = field(w[2]!);
			if (offsets.has(n) || packed.has(n)) continue;
			if (type === 1) offsets.set(n, a);
			else if (type === 2) packed.set(n, { stm: a, index: b });
		}
	}
	return { ok: true, value: { offsets, packed, trailer: d, streamed: true } };
}

function readXrefSection(src: Source, at: number): PdfRead<XrefSection> {
	const got = windowed<PdfRead<XrefSection> | "stream">(src, at, (text, atEof) => {
		let i = skipWs(text, 0);
		if (!text.startsWith("xref", i)) return { value: "stream" };
		i += 4;
		const offsets = new Map<number, number>();
		const packed = new Map<number, Packed>();
		let rows = 0;
		for (;;) {
			i = skipWs(text, i);
			if (i + 48 > text.length && !atEof) return null;
			if (text.startsWith("trailer", i)) {
				const d = skipWs(text, i + 7);
				const e = valueEnd(text, d);
				if (e >= text.length && !atEof) return null;
				const trailer = dictEntries(text.slice(d, e));
				return { value: { ok: true, value: { offsets, packed, trailer, streamed: false } } };
			}
			const head = /^(\d+)\s+(\d+)/.exec(text.slice(i, i + 48));
			if (!head) {
				return { value: { ok: false, reason: tl("a cross-reference subsection could not be read") } };
			}
			let n = Number(head[1]);
			const count = Number(head[2]);
			if (count > 1e7) {
				return { value: { ok: false, reason: tl("a cross-reference subsection is impossibly long") } };
			}
			i = skipWs(text, i + head[0].length);
			for (let k = 0; k < count; k++) {
				if (rows++ >= MAX_XREF_ROWS) {
					return {
						value: { ok: false, reason: tl("the cross-reference table declares more than {MAX_XREF_ROWS} rows", { MAX_XREF_ROWS }) },
					};
				}
				if (i + 32 > text.length && !atEof) return null;
				const entry = /^(\d{1,10})\s+(\d{1,5})\s+([nf])/.exec(text.slice(i, i + 32));
				if (!entry) {
					return { value: { ok: false, reason: tl("a cross-reference entry could not be read") } };
				}
				if (entry[3] === "n" && !offsets.has(n)) offsets.set(n, Number(entry[1]));
				n++;
				i = skipWs(text, i + entry[0].length);
			}
		}
	});
	if (got === null) return { ok: false, reason: tl("the cross-reference table runs past the end of the file") };
	if (got === "stream") return readXrefStream(src, at);
	return got;
}

export function readPdf(input: string | Uint8Array): PdfRead<PdfDoc> {
	const src = sourceOf(input);
	let tail = 2048;
	let text = "";
	let key = -1;
	for (;;) {
		const from = Math.max(0, src.bytes.length - tail);
		text = src.text(from, src.bytes.length);
		key = text.lastIndexOf("startxref");
		if (key >= 0 || from === 0 || tail > 1 << 20) break;
		tail *= 8;
	}
	if (key < 0) return { ok: false, reason: tl("the file ends without a startxref") };
	const m = /startxref\s+(\d+)/.exec(text.slice(key, key + 64));
	if (!m) return { ok: false, reason: tl("startxref names no offset") };
	const first = Number(m[1]);
	const offsets = new Map<number, number>();
	const packed = new Map<number, Packed>();
	const seen = new Set<number>();
	let size = 0;
	let rootNum = -1;
	let trailerId: string | null = null;
	let infoRef: string | null = null;
	let streamed = false;
	let at: number | null = first;
	const take = (section: XrefSection): void => {
		for (const [n, off] of section.offsets) {
			if (!offsets.has(n) && !packed.has(n)) offsets.set(n, off);
		}
		for (const [n, where] of section.packed) {
			if (!offsets.has(n) && !packed.has(n)) packed.set(n, where);
		}
	};
	while (at !== null) {
		if (seen.has(at)) return { ok: false, reason: tl("the cross-reference chain points back at itself") };
		if (seen.size > 64) return { ok: false, reason: tl("the cross-reference chain is too long to follow") };
		seen.add(at);
		const section = readXrefSection(src, at);
		if (!section.ok) return section;
		take(section.value);
		const trailer = section.value.trailer;
		if (trailer.has("/Encrypt")) return { ok: false, reason: ENCRYPTED_REASON };
		if (rootNum < 0) rootNum = asRef(trailer.get("/Root")) ?? -1;
		if (size === 0) size = Number(trailer.get("/Size") ?? 0);
		if (trailerId === null) trailerId = trailer.get("/ID") ?? null;
		if (infoRef === null) infoRef = trailer.get("/Info") ?? null;
		if (at === first) streamed = section.value.streamed;
		const also = trailer.get("/XRefStm");
		if (also !== undefined && /^\d+$/.test(also) && !seen.has(Number(also))) {
			seen.add(Number(also));
			const extra = readXrefStream(src, Number(also));
			if (extra.ok) take(extra.value);
		}
		const prev = trailer.get("/Prev");
		at = prev !== undefined && /^\d+$/.test(prev) ? Number(prev) : null;
	}
	if (rootNum < 0) return { ok: false, reason: tl("the trailer names no catalog") };
	if (!Number.isInteger(size) || size <= 0) return { ok: false, reason: tl("the trailer declares no size") };
	return {
		ok: true,
		value: {
			bytes: src.bytes,
			text: src.text,
			offsets,
			packed,
			size,
			rootNum,
			trailerId,
			infoRef,
			startxref: first,
			streamed,
			unpacked: new Map(),
		},
	};
}

export function objectBody(doc: PdfDoc, num: number): string | null {
	const off = doc.offsets.get(num);
	if (off !== undefined) {
		if (off <= 0 || off >= doc.bytes.length) return null;
		return windowed<string | null>(doc, off, (text, atEof) => {
			const i = skipWs(text, 0);
			const head = /^(\d+)\s+(\d+)\s+obj/.exec(text.slice(i, i + 48));
			if (!head || Number(head[1]) !== num || head[2] !== "0") return { value: null };
			const start = skipWs(text, i + head[0].length);
			const end = valueEnd(text, start);
			if (end >= text.length && !atEof) return null;
			return { value: text.slice(start, end) };
		});
	}
	const where = doc.packed.get(num);
	if (where === undefined) return null;
	return unpack(doc, where.stm)?.get(num) ?? null;
}

function unpack(doc: PdfDoc, num: number): Map<number, string> | null {
	const had = doc.unpacked.get(num);
	if (had !== undefined) return had;
	const off = doc.offsets.get(num);
	if (off === undefined) return null;
	const raw = streamAt(doc, off);
	if (raw === null) return null;
	const d = dictEntries(raw.dict);
	if (d.get("/Type") !== "/ObjStm") return null;
	const data = decodeStream(raw);
	if (data === null) return null;
	const text = latin1(data);
	const count = Number(d.get("/N") ?? 0);
	const first = Number(d.get("/First") ?? 0);
	const out = new Map<number, string>();
	const heads = numbersIn(text.slice(0, first));
	for (let i = 0; i < count; i++) {
		const objNum = heads[i * 2];
		const at = heads[i * 2 + 1];
		if (objNum === undefined || at === undefined) break;
		const start = skipWs(text, first + at);
		out.set(objNum, text.slice(start, valueEnd(text, start)));
	}
	doc.unpacked.set(num, out);
	return out;
}

export function deref(doc: PdfDoc, value: string | undefined): string | null {
	if (value === undefined) return null;
	const ref = asRef(value);
	return ref === null ? value : objectBody(doc, ref);
}

export interface PdfPageInfo {
	num: number;
	index: number;
	box: { x: number; y: number; w: number; h: number };
	rotate: number;
	resources: string | null;
	inherited: boolean;
	above?: readonly string[];
}

interface Inherited {
	box: string | null;
	crop: string | null;
	rotate: number;
	resources: string | null;
	above: readonly string[];
}

function boxOf(doc: PdfDoc, value: string | null): { x: number; y: number; w: number; h: number } | null {
	if (value === null) return null;
	const v = value.trim();
	if (!v.startsWith("[") || !v.endsWith("]")) return null;
	const n: number[] = [];
	for (let i = skipWs(v, 1); i < v.length - 1; i = skipWs(v, i)) {
		const end = valueEnd(v, i);
		if (end <= i) return null;
		const ref = asRef(v.slice(i, end));
		const item = ref === null ? v.slice(i, end) : (objectBody(doc, ref) ?? "");
		const num = /^([+-]?(?:\d+\.?\d*|\.\d+))(?:[eE](?:([+-])(\d*)|(\d+)))?$/.exec(item);
		if (!num) return null;
		const at = Number(num[1]) * 10 ** ((num[2] === "-" ? -1 : 1) * Number(num[3] || num[4] || "0"));
		if (!Number.isFinite(at)) return null;
		n.push(at);
		i = end;
	}
	if (n.length !== 4) return null;
	const [x0, y0, x1, y1] = n as [number, number, number, number];
	const box = {
		x: Math.min(x0, x1),
		y: Math.min(y0, y1),
		w: Math.abs(x1 - x0),
		h: Math.abs(y1 - y0),
	};
	return box.w > 0 && box.h > 0 ? box : null;
}

function clip(
	a: { x: number; y: number; w: number; h: number },
	b: { x: number; y: number; w: number; h: number }
): { x: number; y: number; w: number; h: number } | null {
	const x = Math.max(a.x, b.x);
	const y = Math.max(a.y, b.y);
	const w = Math.min(a.x + a.w, b.x + b.w) - x;
	const h = Math.min(a.y + a.h, b.y + b.h) - y;
	return w > 0 && h > 0 ? { x, y, w, h } : null;
}

function pagesFromXfa(doc: PdfDoc, catalog: string): boolean {
	const cat = dictEntries(catalog);
	if (deref(doc, cat.get("/NeedsRendering"))?.trim() !== "true") return false;
	const form = deref(doc, cat.get("/AcroForm"));
	if (form === null || !form.trimStart().startsWith("<<")) return false;
	const entries = dictEntries(form);
	const fields = deref(doc, entries.get("/Fields"))?.trim() ?? "";
	if (/^\[\s*[^\s\]]/.test(fields)) return false;
	const xfa = deref(doc, entries.get("/XFA"))?.trim() ?? "";
	if (xfa.startsWith("[")) return /^\[\s*[^\s\]]/.test(xfa);
	return xfa.startsWith("<<") && dictEntries(xfa).get("/Length")?.trim() !== "0";
}

export function pdfPages(doc: PdfDoc): PdfRead<PdfPageInfo[]> {
	const catalog = objectBody(doc, doc.rootNum);
	if (catalog === null) return { ok: false, reason: tl("the catalog is missing") };
	if (pagesFromXfa(doc, catalog)) return { ok: false, reason: XFA_REASON };
	const rootNum = asRef(dictEntries(catalog).get("/Pages"));
	if (rootNum === null) return { ok: false, reason: tl("the catalog names no page tree") };

	const pages: PdfPageInfo[] = [];
	const seen = new Set<number>();
	let failure: string | null = null;

	const direct = (value: string | undefined): string | undefined => {
		let v = value;
		for (let hops = 0; v !== undefined && hops < 8; hops++) {
			const num = asRef(v);
			if (num === null) return v;
			v = objectBody(doc, num) ?? undefined;
		}
		return undefined;
	};

	const walk = (num: number, from: Inherited, depth: number): void => {
		if (failure !== null) return;
		if (depth > 64) {
			failure = tl("the page tree is nested too deeply");
			return;
		}
		if (seen.has(num)) {
			failure = tl("the page tree points back at itself");
			return;
		}
		seen.add(num);
		const body = objectBody(doc, num);
		if (body === null) {
			failure = tl("page tree object {num} could not be read", { num });
			return;
		}
		const d = dictEntries(body);
		const here: Inherited = {
			box: direct(d.get("/MediaBox")) ?? from.box,
			crop: direct(d.get("/CropBox")) ?? from.crop,
			rotate: d.has("/Rotate") ? (numbersIn(direct(d.get("/Rotate")) ?? "")[0] ?? 0) : from.rotate,
			resources: d.get("/Resources") ?? from.resources,
			above: d.has("/Resources") && from.resources !== null ? [from.resources, ...from.above] : from.above,
		};
		const kidsEntry = d.get("/Kids");
		if (kidsEntry !== undefined) {
			const kids = direct(kidsEntry) ?? "";
			const visible: string[] = [];
			let from = 0;
			for (let j = 0; j < kids.length; ) {
				if (kids[j] === "%") {
					visible.push(kids.slice(from, j));
					while (j < kids.length && kids[j] !== "\n" && kids[j] !== "\r") j++;
					from = j;
				} else {
					j = kids[j] === "(" ? stringEnd(kids, j) : j + 1;
				}
			}
			visible.push(kids.slice(from));
			for (const ref of visible.join("").match(/\d+\s+\d+\s+R/g) ?? []) walk(asRef(ref)!, here, depth + 1);
			return;
		}
		if (here.box === null) {
			failure = tl("page {length} declares no box", { length: pages.length + 1 });
			return;
		}
		const media = boxOf(doc, here.box) ?? { x: 0, y: 0, w: 612, h: 792 };
		const crop = boxOf(doc, here.crop);
		const view = crop === null ? media : (clip(crop, media) ?? media);
		const turn = here.rotate % 90 === 0 ? ((here.rotate % 360) + 360) % 360 : 0;
		pages.push({
			num,
			index: pages.length + 1,
			box: view,
			rotate: turn,
			resources: here.resources,
			inherited: !d.has("/Resources"),
			above: here.above,
		});
	};

	walk(rootNum, { box: null, crop: null, rotate: 0, resources: null, above: [] }, 0);
	if (failure !== null) return { ok: false, reason: failure };
	if (pages.length === 0) return { ok: false, reason: tl("the document has no pages") };
	return { ok: true, value: pages };
}
