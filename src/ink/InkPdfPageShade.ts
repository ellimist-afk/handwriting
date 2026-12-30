import { inflate } from "../pdf/Flate";
import { PdfDoc, PdfPageInfo, asRef, deref, dictEntries, dictSpans, latin1, objectBody } from "../pdf/PdfSyntax";
import { pdfNum } from "./InkPdf";
import { HIGHLIGHTER_ALPHA } from "./PenStyle";
import { relativeLuminance } from "./InkTheme";

export type PageShade = "light" | "dark" | "unknown";

const GRID = 64;
const TONE_GRID = 256;
const TONE_WEIGHTS = [3, 2, 1] as const;
const MAX_STORED = 4 * 1024 * 1024;
const MAX_CONTENT = 4 * 1024 * 1024;
const MAX_WORK = 4_000_000;
const MAX_DEPTH = 256;
const CURVE_STEPS = 8;
const DARK_BELOW = 127.5;

class Unknown extends Error {}

function stop(why: string): never {
	throw new Unknown(why);
}

type Matrix = [number, number, number, number, number, number];

interface Rect {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

interface State {
	ctm: Matrix;
	fill: number | null;
	stroke: number | null;
	fillSpace: number;
	strokeSpace: number;
	lineWidth: number;
	clip: Rect | null;
	clipExact: boolean;
	plain: boolean;
	textMode: number;
}

const byte = (v: number): number => Math.min(255, Math.max(0, Math.round(v * 255)));

const luminance = (r: number, g: number, b: number): number =>
	0.2126 * byte(r) + 0.7152 * byte(g) + 0.0722 * byte(b);

function greyOf(r: number, g: number, b: number): number {
	const [R, G, B] = [byte(r), byte(g), byte(b)];
	if (R === G && G === B) return R;
	const lum = relativeLuminance(R, G, B);
	return 255 * (lum <= 0.0031308 ? 12.92 * lum : 1.055 * Math.pow(lum, 1 / 2.4) - 0.055);
}

interface Reading {
	side: number;
	tone: (r: number, g: number, b: number) => number;
	unsure: (held: number, fill: number) => number;
	lightLines: boolean;
	layers: boolean;
}
const SHADE: Reading = { side: GRID, tone: luminance, unsure: Math.min, lightLines: false, layers: true };
const TONE: Reading = { side: TONE_GRID, tone: greyOf, unsure: Math.max, lightLines: true, layers: false };

function colourOf(n: number, c: readonly number[], tone: Reading["tone"]): number | null {
	if (c.length !== n || c.some((v) => !Number.isFinite(v))) return null;
	if (n === 1) return tone(c[0]!, c[0]!, c[0]!);
	if (n === 3) return tone(c[0]!, c[1]!, c[2]!);
	if (n === 4) return c.every((v) => v <= 0) ? 255 : null;
	return null;
}

const initialColour = (n: number): number | null => (n === 1 || n === 3 ? 0 : null);

function concat(m: Matrix, ctm: Matrix): Matrix {
	const [a, b, c, d, e, f] = m;
	const [A, B, C, D, E, F] = ctm;
	return [a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F];
}

function apply(m: Matrix, x: number, y: number): [number, number] {
	return [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];
}

function storedStream(doc: PdfDoc, num: number): { dict: string; data: Uint8Array } {
	const off = doc.offsets.get(num);
	if (off === undefined) stop("content is not a stream at an offset");
	const dict = objectBody(doc, num);
	if (dict === null || !dict.startsWith("<<")) stop("content is not a stream");
	const head = doc.text(off, off + dict.length + 4096);
	const at = head.indexOf(dict);
	if (at < 0) stop("content dictionary not found where it was read");
	let k = at + dict.length;
	while (k < head.length && " \t\r\n\f\0".includes(head[k]!)) k++;
	if (!head.startsWith("stream", k)) stop("content has no stream keyword");
	k += 6;
	if (head[k] === "\r") k++;
	if (head[k] === "\n") k++;
	const from = off + k;
	const d = dictEntries(dict);
	if (d.has("/F")) stop("content stream lives in another file");
	const declared = d.get("/Length");
	const resolved = declared === undefined ? undefined : asRef(declared) === null ? declared : deref(doc, declared) ?? undefined;
	let len = resolved !== undefined && /^\s*\d+\s*$/.test(resolved) ? Number(resolved) : -1;
	if (len > MAX_STORED) stop("content stream is over the size cap");
	if (len < 0 || from + len > doc.bytes.length || !/^\s*endstream/.test(doc.text(from + len, from + len + 20))) {
		len = endstreamAt(doc.bytes, from) - from;
		if (len < 0) stop("content stream has no end");
		while (len > 0 && (doc.bytes[from + len - 1] === 0x0a || doc.bytes[from + len - 1] === 0x0d)) len--;
	}
	if (len > MAX_STORED) stop("content stream is over the size cap");
	return { dict, data: doc.bytes.subarray(from, from + len) };
}

function endstreamAt(bytes: Uint8Array, from: number): number {
	const word = [0x65, 0x6e, 0x64, 0x73, 0x74, 0x72, 0x65, 0x61, 0x6d];
	const last = Math.min(bytes.length - word.length, from + MAX_STORED + 2);
	outer: for (let i = from; i <= last; i++) {
		for (let j = 0; j < word.length; j++) if (bytes[i + j] !== word[j]) continue outer;
		return i;
	}
	return -1;
}

function opened(doc: PdfDoc, num: number, budget: number): Uint8Array {
	const { dict, data } = storedStream(doc, num);
	const d = dictEntries(dict);
	const filter = d.get("/Filter");
	if (filter === undefined) {
		if (data.length > budget) stop("content is over the size cap");
		return data;
	}
	const names = filter.match(/\/[A-Za-z0-9]+/g) ?? [];
	const rest = filter.replace(/\/[A-Za-z0-9]+/g, "").replace(/[[\]\s]/g, "");
	if (names.length !== 1 || names[0] !== "/FlateDecode" || rest !== "") stop(`content filter ${filter}`);
	if (d.has("/DecodeParms") || d.has("/DecodeParams")) stop("content filter has parameters");
	const out = inflate(data, budget);
	if (out === null) stop("content does not inflate within the cap");
	return out;
}

function contentNumbers(doc: PdfDoc, page: PdfPageInfo): number[] {
	const body = objectBody(doc, page.num);
	if (body === null) stop("page could not be read");
	const contents = dictEntries(body).get("/Contents");
	if (contents === undefined) return [];
	const ref = asRef(contents);
	const list = ref === null ? contents : objectBody(doc, ref);
	if (list === null) stop("contents name a missing object");
	if (ref !== null && list.startsWith("<<")) return [ref];
	if (!list.startsWith("[") || !list.endsWith("]")) stop("contents are not a stream or an array");
	const inner = list.slice(1, -1);
	const refs = [...inner.matchAll(/(\d+)\s+(\d+)\s+R/g)];
	if (inner.replace(/(\d+)\s+(\d+)\s+R/g, "").trim() !== "") stop("contents array holds something that is not a reference");
	return refs.map((m) => Number(m[1]));
}

type Token =
	| { k: "num"; v: number }
	| { k: "name"; v: string }
	| { k: "op"; v: string }
	| { k: "other" };

const WS = " \t\r\n\f\0";
const DELIM = "()<>[]{}/%";
const regular = (c: string): boolean => !WS.includes(c) && !DELIM.includes(c);

function* tokens(src: string): Generator<Token> {
	let i = 0;
	const n = src.length;
	while (i < n) {
		const c = src[i]!;
		if (WS.includes(c)) {
			i++;
			continue;
		}
		if (c === "%") {
			while (i < n && src[i] !== "\n" && src[i] !== "\r") i++;
			continue;
		}
		if (c === "(") {
			let depth = 0;
			for (; i < n; i++) {
				const s = src[i]!;
				if (s === "\\") i++;
				else if (s === "(") depth++;
				else if (s === ")" && --depth === 0) break;
			}
			if (i >= n) stop("a string runs off the end");
			i++;
			yield { k: "other" };
			continue;
		}
		if (c === "<" && src[i + 1] === "<") {
			i = closing(src, i, "<<", ">>");
			yield { k: "other" };
			continue;
		}
		if (c === "<") {
			const end = src.indexOf(">", i);
			if (end < 0) stop("a hex string runs off the end");
			i = end + 1;
			yield { k: "other" };
			continue;
		}
		if (c === "[") {
			i = closing(src, i, "[", "]");
			yield { k: "other" };
			continue;
		}
		if (c === "]" || c === ">" || c === "{" || c === "}" || c === ")") stop(`a stray ${c}`);
		if (c === "/") {
			let j = i + 1;
			while (j < n && regular(src[j]!)) j++;
			yield { k: "name", v: src.slice(i, j) };
			i = j;
			continue;
		}
		let j = i;
		while (j < n && regular(src[j]!)) j++;
		const word = src.slice(i, j);
		i = j;
		if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) yield { k: "num", v: Number(word) };
		else yield { k: "op", v: word };
	}
}

function closing(src: string, i: number, open: string, close: string): number {
	let depth = 0;
	let j = i;
	while (j < src.length) {
		if (src.startsWith(open, j)) {
			depth++;
			j += open.length;
		} else if (src.startsWith(close, j)) {
			j += close.length;
			if (--depth === 0) return j;
		} else if (src[j] === "(") {
			let d = 0;
			for (; j < src.length; j++) {
				const s = src[j]!;
				if (s === "\\") j++;
				else if (s === "(") d++;
				else if (s === ")" && --d === 0) break;
			}
			j++;
		} else {
			j++;
		}
	}
	stop(`a ${open} runs off the end`);
}

const IGNORED = new Set([
	"J", "j", "M", "d", "ri", "i",
	"BT", "Tc", "Tw", "Tz", "TL", "Tf", "Ts", "Td", "TD", "Tm", "T*",
	"MP", "DP", "BMC", "EMC",
]);

const OPAQUE_TO_US: Record<string, string> = {
	Do: "a picture or form is drawn",
	sh: "a shading is painted",
	BI: "an inline image is drawn",
	d0: "a glyph procedure operator",
	d1: "a glyph procedure operator",
};

function spaceComponents(doc: PdfDoc, resources: Map<string, string>, name: string): number {
	if (name === "/DeviceGray") return 1;
	if (name === "/DeviceRGB") return 3;
	if (name === "/DeviceCMYK") return 4;
	const spaces = deref(doc, resources.get("/ColorSpace"));
	if (spaces === null || !spaces.startsWith("<<")) return 0;
	const value = deref(doc, dictEntries(spaces).get(name));
	if (value === null) return 0;
	if (value === "/DeviceGray") return 1;
	if (value === "/DeviceRGB") return 3;
	if (value === "/DeviceCMYK") return 4;
	if (!value.startsWith("[")) return 0;
	const family = /^\[\s*(\/[A-Za-z]+)/.exec(value)?.[1];
	if (family === "/CalGray") return 1;
	if (family === "/CalRGB") return 3;
	if (family === "/ICCBased") {
		const stream = asRef(/^\[\s*\/ICCBased\s+(\d+\s+\d+\s+R)\s*\]$/.exec(value)?.[1]);
		const dict = stream === null ? null : objectBody(doc, stream);
		const n = dict === null ? NaN : Number(dictEntries(dict).get("/N"));
		return n === 1 || n === 3 || n === 4 ? n : 0;
	}
	return 0;
}

function plainState(doc: PdfDoc, resources: Map<string, string>, name: string): { plain: boolean; lineWidth?: number } {
	const states = deref(doc, resources.get("/ExtGState"));
	if (states === null || !states.startsWith("<<")) return { plain: false };
	const state = deref(doc, dictEntries(states).get(name));
	if (state === null || !state.startsWith("<<")) return { plain: false };
	const d = dictEntries(state);
	const one = (key: string): boolean => {
		const v = d.get(key);
		return v === undefined || Number(v) >= 1;
	};
	const bm = d.get("/BM");
	const blendOk = bm === undefined || /^\[?\s*\/(Normal|Compatible)\b/.test(bm);
	const mask = d.get("/SMask");
	const maskOk = mask === undefined || mask === "/None";
	const transferOk = !d.has("/TR") && !d.has("/TR2");
	const lw = d.get("/LW");
	return {
		plain: one("/ca") && one("/CA") && blendOk && maskOk && transferOk,
		lineWidth: lw !== undefined && Number.isFinite(Number(lw)) ? Number(lw) : undefined,
	};
}

type Poly = number[];

function isAxisRect(poly: Poly): Rect | null {
	const pts: [number, number][] = [];
	for (let i = 0; i < poly.length; i += 2) {
		const p: [number, number] = [poly[i]!, poly[i + 1]!];
		const last = pts[pts.length - 1];
		if (last === undefined || Math.abs(last[0] - p[0]) > 1e-6 || Math.abs(last[1] - p[1]) > 1e-6) pts.push(p);
	}
	if (pts.length === 5 && Math.abs(pts[0]![0] - pts[4]![0]) < 1e-6 && Math.abs(pts[0]![1] - pts[4]![1]) < 1e-6) pts.pop();
	if (pts.length !== 4) return null;
	for (let i = 0; i < 4; i++) {
		const a = pts[i]!;
		const b = pts[(i + 1) % 4]!;
		if (Math.abs(a[0] - b[0]) > 1e-6 && Math.abs(a[1] - b[1]) > 1e-6) return null;
	}
	const xs = pts.map((p) => p[0]);
	const ys = pts.map((p) => p[1]);
	const r = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
	return r.x1 - r.x0 > 0 && r.y1 - r.y0 > 0 ? r : null;
}

export function pageShade(doc: PdfDoc, page: PdfPageInfo): PageShade {
	try {
		return read(doc, page);
	} catch {
		return "unknown";
	}
}

interface Budget {
	left: number;
}

function contentText(doc: PdfDoc, num: number, budget: Budget): string {
	const bytes = opened(doc, num, budget.left);
	budget.left -= bytes.length;
	if (budget.left < 0) stop("content is over the size cap");
	return latin1(bytes);
}

function read(doc: PdfDoc, page: PdfPageInfo): PageShade {
	return readPage(doc, page, (resources, texts) => shadeOf(page, painted(doc, page, resources, texts, SHADE)), () => "light") ?? "unknown";
}

function readPage<T>(
	doc: PdfDoc,
	page: PdfPageInfo,
	judge: (resources: Map<string, string>, texts: readonly string[]) => T,
	paper: () => T
): T | null {
	const { w: bw, h: bh } = page.box;
	if (!(bw > 0 && bh > 0)) stop("the page box is empty");
	const streams = contentNumbers(doc, page);
	if (streams.length === 0) return paper();

	const budget: Budget = { left: MAX_CONTENT };
	const texts = streams.map((n) => contentText(doc, n, budget));

	const res = page.resources === null ? null : deref(doc, page.resources);
	if (page.resources !== null && (res === null || !res.startsWith("<<"))) stop("resources could not be read");
	const resources = res === null ? new Map<string, string>() : dictEntries(res);

	const whole = judged(() => judge(resources, texts));
	if (whole !== null) return whole;
	const before = peeled(doc, resources, texts, budget);
	if (before === null) return null;
	return before.length === 0 ? paper() : judge(resources, before);
}

function judged<T>(reading: () => T): T | null {
	try {
		return reading();
	} catch (e) {
		if (e instanceof Unknown) return null;
		throw e;
	}
}

export interface PageTone {
	readonly box: { x: number; y: number; w: number; h: number };
	readonly grid: Float64Array;
}

export function pageTone(doc: PdfDoc, page: PdfPageInfo): PageTone | null {
	const paper = (): Float64Array => new Float64Array(TONE_GRID * TONE_GRID).fill(255);
	try {
		const grid = readPage(doc, page, (resources, texts) => painted(doc, page, resources, texts, TONE).grid, paper);
		if (grid === null || !grid.every((v) => Number.isFinite(v))) return null;
		return { box: { ...page.box }, grid };
	} catch {
		return null;
	}
}

export function toneUnder(tone: PageTone, points: readonly (readonly [number, number])[]): number {
	const { box, grid } = tone;
	const cell = (v: number, from: number, size: number): number =>
		Number.isFinite(v) ? Math.min(TONE_GRID - 1, Math.max(0, Math.floor(((v - from) / size) * TONE_GRID))) : 0;
	const reach = TONE_WEIGHTS.length - 1;
	const seen = new Map<number, number>();
	let total = 0;
	for (const [x, y] of points) {
		const i = cell(x, box.x, box.w);
		const j = cell(y, box.y, box.h);
		for (let dj = -reach; dj <= reach; dj++) {
			if (j + dj < 0 || j + dj >= TONE_GRID) continue;
			for (let di = -reach; di <= reach; di++) {
				if (i + di < 0 || i + di >= TONE_GRID) continue;
				const weight = TONE_WEIGHTS[Math.abs(dj)]! * TONE_WEIGHTS[Math.abs(di)]!;
				const v = grid[(j + dj) * TONE_GRID + i + di]!;
				seen.set(v, (seen.get(v) ?? 0) + weight);
				total += weight;
			}
		}
	}
	let asDark = 0;
	for (const v of [...seen.keys()].sort((a, b) => a - b)) {
		asDark += seen.get(v)!;
		if (asDark * 3 >= total * 2) return v;
	}
	return 255;
}

function shadeOf(page: PdfPageInfo, { grid, strokeDark }: { grid: Float64Array; strokeDark: number }): PageShade {
	const { w: bw, h: bh } = page.box;
	let sum = 0;
	for (let i = 0; i < grid.length; i++) sum += grid[i]!;
	const mean = sum / grid.length - strokeDark / (bw * bh);
	if (!Number.isFinite(mean)) stop("a mean that is not a finite number");
	return mean < DARK_BELOW ? "dark" : "light";
}

function painted(
	doc: PdfDoc,
	page: PdfPageInfo,
	resources: Map<string, string>,
	texts: readonly string[],
	{ side, tone, unsure, lightLines, layers }: Reading
): { grid: Float64Array; strokeDark: number } {
	const { x: bx, y: by, w: bw, h: bh } = page.box;
	const text = texts.map((t) => `${t}\n`).join("");

	const grid = new Float64Array(side * side).fill(255);
	const cw = bw / side;
	const ch = bh / side;
	const maxWork = MAX_WORK * (side / GRID) ** 2;
	let work = 0;
	let strokeDark = 0;

	let st: State = {
		ctm: [1, 0, 0, 1, 0, 0],
		fill: 0,
		stroke: 0,
		fillSpace: 1,
		strokeSpace: 1,
		lineWidth: 1,
		clip: { x0: bx, y0: by, x1: bx + bw, y1: by + bh },
		clipExact: true,
		plain: true,
		textMode: 0,
	};
	const saved: State[] = [];
	let polys: Poly[] = [];
	let current: Poly | null = null;
	let start: [number, number] | null = null;
	let at: [number, number] | null = null;
	let clipNext = false;
	let textClip = false;
	let compat = 0;
	const operands: Token[] = [];

	const numbers = (count: number, op: string): number[] => {
		if (operands.length < count) stop(`${op} has too few operands`);
		const out = operands.slice(operands.length - count).map((t) => (t.k === "num" ? t.v : NaN));
		if (out.some((v) => !Number.isFinite(v))) stop(`${op} has an operand that is not a number`);
		return out;
	};
	const lastName = (op: string): string => {
		const t = operands[operands.length - 1];
		if (t === undefined || t.k !== "name") stop(`${op} names nothing`);
		return t.v;
	};

	const moveTo = (x: number, y: number): void => {
		const p = apply(st.ctm, x, y);
		current = [p[0], p[1]];
		polys.push(current);
		start = p;
		at = p;
	};
	const lineTo = (x: number, y: number): void => {
		if (current === null || at === null) stop("a line with no current point");
		const p = apply(st.ctm, x, y);
		current.push(p[0], p[1]);
		at = p;
	};
	const curveTo = (p1: [number, number], p2: [number, number], p3: [number, number]): void => {
		if (current === null || at === null) stop("a curve with no current point");
		const p0 = at;
		for (let s = 1; s <= CURVE_STEPS; s++) {
			const t = s / CURVE_STEPS;
			const u = 1 - t;
			const a = u * u * u;
			const b = 3 * u * u * t;
			const c = 3 * u * t * t;
			const d = t * t * t;
			current.push(a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]);
		}
		at = p3;
	};
	const closePath = (): void => {
		if (current !== null && start !== null) {
			current.push(start[0], start[1]);
			at = start;
		}
	};
	const endPath = (): void => {
		if (clipNext) {
			const only = polys.filter((p) => p.length >= 6);
			const rect = only.length === 1 ? isAxisRect(only[0]!) : null;
			if (st.clip === null) {
				/* empty */
			} else if (rect === null) {
				st.clipExact = false;
			} else {
				const c = st.clip;
				st.clip = { x0: Math.max(c.x0, rect.x0), y0: Math.max(c.y0, rect.y0), x1: Math.min(c.x1, rect.x1), y1: Math.min(c.y1, rect.y1) };
			}
			clipNext = false;
		}
		polys = [];
		current = null;
		start = null;
		at = null;
	};

	const fill = (evenOdd: boolean): void => {
		if (!st.plain) stop("a fill under transparency, a blend or a soft mask");
		if (st.fill === null) stop("a fill in a colour this reader cannot say");
		if (st.clip === null) stop("a fill under a glyph clip");
		const shapes = polys.filter((p) => p.length >= 6);
		if (shapes.length === 0) return;
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
		for (const p of shapes) {
			for (let i = 0; i < p.length; i += 2) {
				x0 = Math.min(x0, p[i]!);
				x1 = Math.max(x1, p[i]!);
				y0 = Math.min(y0, p[i + 1]!);
				y1 = Math.max(y1, p[i + 1]!);
			}
		}
		if (!(Number.isFinite(x0) && Number.isFinite(y0) && Number.isFinite(x1) && Number.isFinite(y1))) {
			stop("a fill with a point that is not a finite number");
		}
		const c = st.clip;
		x0 = Math.max(x0, c.x0);
		y0 = Math.max(y0, c.y0);
		x1 = Math.min(x1, c.x1);
		y1 = Math.min(y1, c.y1);
		const i0 = Math.max(0, Math.ceil((x0 - bx) / cw - 0.5));
		const i1 = Math.min(side - 1, Math.floor((x1 - bx) / cw - 0.5));
		const j0 = Math.max(0, Math.ceil((y0 - by) / ch - 0.5));
		const j1 = Math.min(side - 1, Math.floor((y1 - by) / ch - 0.5));
		if (i0 > i1 || j0 > j1) return;
		const lum = st.fill;
		const bound = !st.clipExact;
		const rect = shapes.length === 1 ? isAxisRect(shapes[0]!) : null;
		if (rect !== null) {
			work += (i1 - i0 + 1) * (j1 - j0 + 1);
			if (!(work <= maxWork)) stop("the fills are past the work cap, or their work is not a number");
			for (let j = j0; j <= j1; j++) {
				for (let i = i0; i <= i1; i++) grid[j * side + i] = bound ? unsure(grid[j * side + i]!, lum) : lum;
			}
			return;
		}
		let edges = 0;
		for (const p of shapes) edges += p.length / 2;
		work += (i1 - i0 + 1) * (j1 - j0 + 1) * edges;
		if (!(work <= maxWork)) stop("the fills are past the work cap, or their work is not a number");
		for (let j = j0; j <= j1; j++) {
			const py = by + (j + 0.5) * ch;
			const crossAt: number[] = [];
			const crossWay: number[] = [];
			for (const p of shapes) {
				const m = p.length;
				for (let k = 0; k < m; k += 2) {
					const ax = p[k]!, ay = p[k + 1]!;
					const bxx = p[(k + 2) % m]!, byy = p[(k + 3) % m]!;
					if ((ay <= py) !== (byy <= py)) {
						crossAt.push(ax + ((py - ay) * (bxx - ax)) / (byy - ay));
						crossWay.push(byy > ay ? 1 : -1);
					}
				}
			}
			for (let i = i0; i <= i1; i++) {
				const px = bx + (i + 0.5) * cw;
				let wind = 0;
				let cross = 0;
				for (let k = 0; k < crossAt.length; k++) {
					if (crossAt[k]! > px) {
						cross++;
						wind += crossWay[k]!;
					}
				}
				if (evenOdd ? cross % 2 === 1 : wind !== 0) grid[j * side + i] = bound ? unsure(grid[j * side + i]!, lum) : lum;
			}
		}
	};

	const lighten = (lum: number, clip: Rect, half: number): void => {
		for (const p of polys) {
			for (let k = 2; k < p.length; k += 2) {
				const x0 = Math.max(clip.x0, Math.min(p[k - 2]!, p[k]!) - half);
				const x1 = Math.min(clip.x1, Math.max(p[k - 2]!, p[k]!) + half);
				const y0 = Math.max(clip.y0, Math.min(p[k - 1]!, p[k + 1]!) - half);
				const y1 = Math.min(clip.y1, Math.max(p[k - 1]!, p[k + 1]!) + half);
				const i0 = Math.max(0, Math.ceil((x0 - bx) / cw - 0.5));
				const i1 = Math.min(side - 1, Math.floor((x1 - bx) / cw - 0.5));
				const j0 = Math.max(0, Math.ceil((y0 - by) / ch - 0.5));
				const j1 = Math.min(side - 1, Math.floor((y1 - by) / ch - 0.5));
				if (i0 > i1 || j0 > j1) continue;
				work += (i1 - i0 + 1) * (j1 - j0 + 1);
				if (!(work <= maxWork)) stop("the lines are past the work cap, or their work is not a number");
				for (let j = j0; j <= j1; j++) {
					for (let i = i0; i <= i1; i++) grid[j * side + i] = Math.max(grid[j * side + i]!, lum);
				}
			}
		}
	};

	const stroke = (): void => {
		if (!st.plain) stop("a stroke under transparency, a blend or a soft mask");
		if (st.stroke === null) stop("a stroke in a colour this reader cannot say");
		if (st.clip === null) stop("a stroke under a glyph clip");
		const [a, b, c, d] = st.ctm;
		const width = Math.max(st.lineWidth, 0) * Math.sqrt(Math.abs(a * d - b * c));
		let length = 0;
		for (const p of polys) {
			for (let i = 2; i < p.length; i += 2) length += Math.hypot(p[i]! - p[i - 2]!, p[i + 1]! - p[i - 1]!);
		}
		strokeDark += length * Math.max(width, 0.25) * Math.max(0, 255 - st.stroke);
		if (lightLines) lighten(st.stroke, st.clip, (Math.max(st.lineWidth, 0) / 2) * Math.max(Math.hypot(a, b), Math.hypot(c, d)));
	};

	for (const t of tokens(text)) {
		if (t.k !== "op") {
			operands.push(t);
			if (operands.length > 64) stop("an operator with more operands than any takes");
			continue;
		}
		const op = t.v;
		switch (op) {
			case "q":
				if (saved.length >= MAX_DEPTH) stop("q nests too deep");
				saved.push({ ...st, clip: st.clip === null ? null : { ...st.clip } });
				break;
			case "Q":
				if (saved.length > 0) st = saved.pop()!;
				break;
			case "cm": {
				const [a, b, c, d, e, f] = numbers(6, op) as Matrix;
				st.ctm = concat([a, b, c, d, e, f], st.ctm);
				if (!st.ctm.every(Number.isFinite)) stop("a matrix that is not a finite number");
				break;
			}
			case "w":
				st.lineWidth = numbers(1, op)[0]!;
				break;
			case "gs": {
				const g = plainState(doc, resources, lastName(op));
				st.plain = st.plain && g.plain;
				if (g.lineWidth !== undefined) st.lineWidth = g.lineWidth;
				break;
			}
			case "m": {
				const [x, y] = numbers(2, op);
				moveTo(x!, y!);
				break;
			}
			case "l": {
				const [x, y] = numbers(2, op);
				lineTo(x!, y!);
				break;
			}
			case "c": {
				const [x1, y1, x2, y2, x3, y3] = numbers(6, op) as [number, number, number, number, number, number];
				curveTo(apply(st.ctm, x1, y1), apply(st.ctm, x2, y2), apply(st.ctm, x3, y3));
				break;
			}
			case "v": {
				const [x2, y2, x3, y3] = numbers(4, op) as [number, number, number, number];
				if (at === null) stop("a curve with no current point");
				curveTo(at, apply(st.ctm, x2, y2), apply(st.ctm, x3, y3));
				break;
			}
			case "y": {
				const [x1, y1, x3, y3] = numbers(4, op) as [number, number, number, number];
				const end = apply(st.ctm, x3, y3);
				curveTo(apply(st.ctm, x1, y1), end, end);
				break;
			}
			case "h":
				closePath();
				break;
			case "re": {
				const [x, y, w, h] = numbers(4, op);
				moveTo(x!, y!);
				lineTo(x! + w!, y!);
				lineTo(x! + w!, y! + h!);
				lineTo(x!, y! + h!);
				closePath();
				break;
			}
			case "f":
			case "F":
				fill(false);
				endPath();
				break;
			case "f*":
				fill(true);
				endPath();
				break;
			case "B":
			case "B*":
				fill(op === "B*");
				stroke();
				endPath();
				break;
			case "b":
			case "b*":
				closePath();
				fill(op === "b*");
				stroke();
				endPath();
				break;
			case "S":
				stroke();
				endPath();
				break;
			case "s":
				closePath();
				stroke();
				endPath();
				break;
			case "n":
				endPath();
				break;
			case "W":
			case "W*":
				clipNext = true;
				break;
			case "g":
				st.fill = colourOf(1, numbers(1, op), tone);
				st.fillSpace = 1;
				break;
			case "G":
				st.stroke = colourOf(1, numbers(1, op), tone);
				st.strokeSpace = 1;
				break;
			case "rg":
				st.fill = colourOf(3, numbers(3, op), tone);
				st.fillSpace = 3;
				break;
			case "RG":
				st.stroke = colourOf(3, numbers(3, op), tone);
				st.strokeSpace = 3;
				break;
			case "k":
				st.fill = colourOf(4, numbers(4, op), tone);
				st.fillSpace = 4;
				break;
			case "K":
				st.stroke = colourOf(4, numbers(4, op), tone);
				st.strokeSpace = 4;
				break;
			case "cs":
				st.fillSpace = spaceComponents(doc, resources, lastName(op));
				st.fill = initialColour(st.fillSpace);
				break;
			case "CS":
				st.strokeSpace = spaceComponents(doc, resources, lastName(op));
				st.stroke = initialColour(st.strokeSpace);
				break;
			case "sc":
			case "scn":
				st.fill = scColour(st.fillSpace, operands, tone);
				break;
			case "SC":
			case "SCN":
				st.stroke = scColour(st.strokeSpace, operands, tone);
				break;
			case "Tr":
				st.textMode = numbers(1, op)[0]!;
				break;
			case "Tj":
			case "TJ":
			case "'":
			case "\"":
				if (st.textMode >= 4) textClip = true;
				break;
			case "ET":
				if (textClip) st.clip = null;
				textClip = false;
				break;
			case "BDC": {
				const tag = operands[operands.length - 2];
				if (!layers && tag !== undefined && tag.k === "name" && tag.v === "/OC") stop("a layer, which may be off");
				break;
			}
			case "BX":
				compat++;
				break;
			case "EX":
				if (compat > 0) compat--;
				break;
			default:
				if (op in OPAQUE_TO_US) stop(OPAQUE_TO_US[op]!);
				if (!IGNORED.has(op) && compat === 0) stop(`operator ${op}`);
		}
		operands.length = 0;
	}

	return { grid, strokeDark };
}

function scColour(n: number, operands: readonly Token[], tone: Reading["tone"]): number | null {
	if (n === 0) return null;
	if (operands.some((t) => t.k !== "num")) return null;
	return colourOf(n, operands.map((t) => (t as { v: number }).v), tone);
}

class NotOurs extends Error {}

function notOurs(): never {
	throw new NotOurs();
}

const OUR_ALPHA = pdfNum(HIGHLIGHTER_ALPHA);

function peeled(doc: PdfDoc, resources: Map<string, string>, texts: readonly string[], budget: Budget): string[] | null {
	let list = [...texts];
	let peels = 0;
	for (;;) {
		const n = list.length;
		if (n === 0) break;
		const guarded = n >= 3 && onlyOp(list[0]!, "q") && onlyOp(list[n - 2]!, "Q");
		if (!(n === 1 || guarded) || !ourInk(doc, resources, list[n - 1]!, budget)) break;
		list = n === 1 ? [] : list.slice(1, n - 2);
		peels++;
	}
	return peels === 0 ? null : list;
}

function onlyOp(text: string, op: string): boolean {
	let count = 0;
	for (const t of tokens(text)) if (++count > 1 || t.k !== "op" || t.v !== op) return false;
	return count === 1;
}

function ourInk(doc: PdfDoc, resources: Map<string, string>, text: string, budget: Budget): boolean {
	try {
		const c = new Cursor(text);
		const draw = c.draw();
		if (draw !== null) {
			ourState(doc, resources, draw[0], true);
			ourGroup(doc, resources, draw[1], budget);
			if (!c.done) wrapped(c, () => c.runs());
		} else {
			wrapped(c, () => {
				const wash = c.wash();
				if (wash === null) notOurs();
				ourState(doc, resources, wash, false);
				c.runs();
				c.op("Q");
				c.runs();
			});
		}
		return c.done;
	} catch (e) {
		if (e instanceof NotOurs) return false;
		throw e;
	}
}

function wrapped(c: Cursor, inner: () => void): void {
	const first = c.bracketCm();
	if (first === null) notOurs();
	if (isFlip(first)) {
		inner();
		c.op("Q");
		return;
	}
	if (isTurn(first)) {
		const scale = c.cm();
		if (scale !== null && !isScale(scale)) notOurs();
	} else if (!isScale(first)) notOurs();
	const flip = c.bracketCm();
	if (flip === null || !isFlip(flip)) notOurs();
	inner();
	c.op("Q");
	c.op("Q");
}

const isFlip = (m: Matrix): boolean => m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === -1 && m[4] === 0 && m[5] > 0;

const isTurn = (m: Matrix): boolean =>
	[
		[1, 0, 0, 1],
		[0, 1, -1, 0],
		[-1, 0, 0, -1],
		[0, -1, 1, 0],
	].some((t) => t.every((v, k) => m[k] === v));

const isScale = (m: Matrix): boolean => m[0] > 0 && m[1] === 0 && m[2] === 0 && m[3] === m[0] && m[4] === 0 && m[5] === 0;

function exactEntries(dict: string): Map<string, string> | null {
	if (!dict.startsWith("<<") || !dict.endsWith(">>")) return null;
	const spans = dictSpans(dict);
	const end = spans.length === 0 ? 2 : spans[spans.length - 1]!.end;
	if (!/^[ \t\r\n\f\0]*$/.test(dict.slice(end, dict.length - 2))) return null;
	const d = dictEntries(dict);
	return d.size === spans.length ? d : null;
}

function ourState(doc: PdfDoc, resources: Map<string, string>, name: string, blend: boolean): void {
	const states = deref(doc, resources.get("/ExtGState"));
	const state = states === null || !states.startsWith("<<") ? null : deref(doc, dictEntries(states).get(name));
	const d = state === null ? null : exactEntries(state);
	if (d === null) notOurs();
	const keys = blend && d.has("/BM") ? 4 : 3;
	if (d.size !== keys || d.get("/Type") !== "/ExtGState" || d.get("/ca") !== OUR_ALPHA || d.get("/CA") !== OUR_ALPHA) notOurs();
	if (keys === 4 && d.get("/BM") !== "/Multiply") notOurs();
}

const GROUP_KEYS = new Set(["/Type", "/Subtype", "/BBox", "/Group", "/Resources", "/Length", "/Filter"]);

const NUMBER = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)`;
const BOX = new RegExp(String.raw`^\[\s*(?:${NUMBER}\s+){3}${NUMBER}\s*\]$`);

function ourGroup(doc: PdfDoc, resources: Map<string, string>, name: string, budget: Budget): void {
	const forms = deref(doc, resources.get("/XObject"));
	const num = forms === null || !forms.startsWith("<<") ? null : asRef(dictEntries(forms).get(name));
	const dict = num === null ? null : objectBody(doc, num);
	const d = dict === null ? null : exactEntries(dict);
	if (num === null || d === null) notOurs();
	for (const k of d.keys()) if (!GROUP_KEYS.has(k)) notOurs();
	const group = exactEntries(d.get("/Group") ?? "");
	const own = exactEntries(d.get("/Resources") ?? "");
	if (
		d.get("/Type") !== "/XObject" ||
		d.get("/Subtype") !== "/Form" ||
		!BOX.test(d.get("/BBox") ?? "") ||
		!d.has("/Length") ||
		group === null ||
		group.size !== 2 ||
		group.get("/S") !== "/Transparency" ||
		group.get("/I") !== "true" ||
		own === null ||
		own.size !== 0
	) {
		notOurs();
	}
	const c = new Cursor(contentText(doc, num, budget));
	wrapped(c, () => c.runs());
	if (!c.done) notOurs();
}

class Cursor {
	private readonly t: Token[];
	private i = 0;

	constructor(text: string) {
		this.t = [...tokens(text)];
	}

	get done(): boolean {
		return this.i === this.t.length;
	}

	private isOp(k: number, v: string): boolean {
		const x = this.t[this.i + k];
		return x !== undefined && x.k === "op" && x.v === v;
	}

	private nums(count: number, from = 0): number[] | null {
		const out: number[] = [];
		for (let k = from; k < from + count; k++) {
			const x = this.t[this.i + k];
			if (x === undefined || x.k !== "num") return null;
			out.push(x.v);
		}
		return out;
	}

	private name(k: number): string | null {
		const x = this.t[this.i + k];
		return x !== undefined && x.k === "name" ? x.v : null;
	}

	op(v: string): void {
		if (!this.isOp(0, v)) notOurs();
		this.i++;
	}

	draw(): [string, string] | null {
		const a = this.name(1);
		const b = this.name(3);
		if (!this.isOp(0, "q") || a === null || !this.isOp(2, "gs") || b === null || !this.isOp(4, "Do") || !this.isOp(5, "Q")) {
			return null;
		}
		this.i += 6;
		return [a, b];
	}

	wash(): string | null {
		const a = this.name(1);
		if (!this.isOp(0, "q") || a === null || !this.isOp(2, "gs")) return null;
		this.i += 3;
		return a;
	}

	bracketCm(): Matrix | null {
		const m = this.nums(6, 1);
		if (!this.isOp(0, "q") || m === null || !this.isOp(7, "cm")) return null;
		this.i += 8;
		return m as Matrix;
	}

	cm(): Matrix | null {
		const m = this.nums(6);
		if (m === null || !this.isOp(6, "cm")) return null;
		this.i += 7;
		return m as Matrix;
	}

	runs(): void {
		let colour = false;
		let open = false;
		for (;;) {
			if (this.isOp(0, "Q")) {
				if (open) notOurs();
				return;
			}
			if (this.isOp(0, "f")) {
				if (!open) notOurs();
				open = false;
				this.i++;
				continue;
			}
			const rgb = this.nums(3);
			if (rgb !== null && this.isOp(3, "rg")) {
				if (open || rgb.some((v) => !(v >= 0 && v <= 1))) notOurs();
				colour = true;
				this.i += 4;
				continue;
			}
			if (this.nums(2) !== null && this.isOp(2, "m")) {
				if (!colour) notOurs();
				this.i += 3;
				for (;;) {
					if (this.nums(2) !== null && this.isOp(2, "l")) this.i += 3;
					else if (this.nums(6) !== null && this.isOp(6, "c")) this.i += 7;
					else break;
				}
				this.op("h");
				open = true;
				continue;
			}
			notOurs();
		}
	}
}
