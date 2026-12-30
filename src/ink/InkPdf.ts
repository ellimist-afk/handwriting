import { InkStroke } from "./Stroke";
import { HIGHLIGHTER_ALPHA } from "./PenStyle";
import { normalizeInkColor } from "./InkColor";
import { exportInkColor, isDarkTheme, readableInkColor } from "./InkTheme";
import { Disc, Pt, strokeOutline } from "./StrokeOutline";

export const PX_TO_PT = 0.75;

const MARGIN_PX = 12;

const K = 0.5522847498307936;

export function pdfNum(v: number): string {
	const r = Math.round(v * 100) / 100;
	if (!Number.isFinite(r) || r === 0) return "0";
	const s = r.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
	return s === "-0" ? "0" : s;
}

export function pdfColor(
	tool: InkStroke["tool"],
	hex: unknown,
	destination?: string | null,
	ownRow = false
): string {
	const stored = normalizeInkColor(tool, hex);
	const safe = !ownRow ? exportInkColor(stored, destination, tool)
		: destination === null || destination === undefined ? stored : readableInkColor(stored, destination, tool);
	const n = Number.parseInt(safe.slice(1), 16);
	return `${pdfNum(((n >> 16) & 0xff) / 255)} ${pdfNum(((n >> 8) & 0xff) / 255)} ${pdfNum((n & 0xff) / 255)}`;
}

export function discOps(d: Disc, turn = 1): string {
	const { x, y, r } = d;
	const k = K * r;
	const kt = k * turn;
	const rt = r * turn;
	return (
		`${pdfNum(x + r)} ${pdfNum(y)} m ` +
		`${pdfNum(x + r)} ${pdfNum(y + kt)} ${pdfNum(x + k)} ${pdfNum(y + rt)} ${pdfNum(x)} ${pdfNum(y + rt)} c ` +
		`${pdfNum(x - k)} ${pdfNum(y + rt)} ${pdfNum(x - r)} ${pdfNum(y + kt)} ${pdfNum(x - r)} ${pdfNum(y)} c ` +
		`${pdfNum(x - r)} ${pdfNum(y - kt)} ${pdfNum(x - k)} ${pdfNum(y - rt)} ${pdfNum(x)} ${pdfNum(y - rt)} c ` +
		`${pdfNum(x + k)} ${pdfNum(y - rt)} ${pdfNum(x + r)} ${pdfNum(y - kt)} ${pdfNum(x + r)} ${pdfNum(y)} c h `
	);
}

function outlineTurn(left: readonly Pt[], right: readonly Pt[]): number {
	const n = left.length + right.length;
	if (n < 3) return 1;
	const at = (i: number): Pt => (i < left.length ? left[i]! : right[n - 1 - i]!);
	let twice = 0;
	for (let i = 0; i < n; i++) {
		const p = at(i);
		const q = at((i + 1) % n);
		twice += p.x * q.y - q.x * p.y;
	}
	return twice < 0 ? -1 : 1;
}

function polyOps(left: readonly Pt[], right: readonly Pt[]): string {
	if (left.length === 0) return "";
	let s = `${pdfNum(left[0]!.x)} ${pdfNum(left[0]!.y)} m `;
	for (let i = 1; i < left.length; i++) s += `${pdfNum(left[i]!.x)} ${pdfNum(left[i]!.y)} l `;
	for (let i = right.length - 1; i >= 0; i--) s += `${pdfNum(right[i]!.x)} ${pdfNum(right[i]!.y)} l `;
	return s + "h ";
}

export function strokePdfOps(stroke: InkStroke): string {
	const o = strokeOutline(stroke);
	if (!o) return "";
	const turn = outlineTurn(o.left, o.right);
	return polyOps(o.left, o.right) + o.discs.map((d) => discOps(d, turn)).join("");
}

function runs(strokes: readonly InkStroke[], destination?: string | null, ownRow = false): string {
	let out = "";
	let i = 0;
	while (i < strokes.length) {
		const color = pdfColor(strokes[i]!.tool, strokes[i]!.color, destination, ownRow);
		let ops = "";
		let open = false;
		while (
			i < strokes.length &&
			pdfColor(strokes[i]!.tool, strokes[i]!.color, destination, ownRow) === color
		) {
			const one = strokePdfOps(strokes[i]!);
			if (one !== "") {
				const pen = strokes[i]!.tool !== "highlighter";
				ops += pen ? `${one}f ` : one;
				open = !pen;
			}
			i++;
		}
		if (ops !== "") out += `${color} rg ${ops}${open ? "f " : ""}`;
	}
	return out;
}

export function inkPdfContent(
	strokes: readonly InkStroke[],
	heightPx: number,
	gsName = "GSa",
	destination?: string | null,
	ownRow = false
): string {
	const hi = strokes.filter((s) => s.tool === "highlighter");
	const pen = strokes.filter((s) => s.tool !== "highlighter");
	let out = `q 1 0 0 -1 0 ${pdfNum(heightPx)} cm `;
	if (hi.length > 0) out += `q /${gsName} gs ${runs(hi, destination, ownRow)}Q `;
	out += runs(pen, destination, ownRow);
	return out + "Q";
}

export function highlightFills(strokes: readonly InkStroke[], destination?: string | null, ownRow = false): string {
	let out = "";
	let color = "";
	for (const s of strokes) {
		if (s.tool !== "highlighter") continue;
		const one = strokePdfOps(s);
		if (one === "") continue;
		const next = pdfColor(s.tool, s.color, destination, ownRow);
		if (next !== color) out += `${next} rg `;
		color = next;
		out += `${one}f `;
	}
	return out;
}

function inkPageBounds(strokes: readonly InkStroke[]): { x: number; y: number; w: number; h: number } {
	let minX = 0, minY = 0;
	let maxX = -Infinity, maxY = -Infinity;
	for (const s of strokes) {
		if (s.points.length === 0) continue;
		if (s.bbox.x < 0) minX = Math.min(minX, Math.floor(s.bbox.x) - MARGIN_PX);
		if (s.bbox.y < 0) minY = Math.min(minY, Math.floor(s.bbox.y) - MARGIN_PX);
		maxX = Math.max(maxX, s.bbox.x + s.bbox.width);
		maxY = Math.max(maxY, s.bbox.y + s.bbox.height);
	}
	if (maxX === -Infinity) return { x: 0, y: 0, w: MARGIN_PX, h: MARGIN_PX };
	return { x: minX, y: minY, w: Math.ceil(maxX) - minX + MARGIN_PX, h: Math.ceil(maxY) - minY + MARGIN_PX };
}

export function inkPageBox(strokes: readonly InkStroke[]): { w: number; h: number } {
	const { w, h } = inkPageBounds(strokes);
	return { w, h };
}

export const MAX_PAGE_UNITS = 14400;

export function pdfUserUnit(widthPx: number, heightPx: number): number {
	const longest = Math.max(widthPx, heightPx) * PX_TO_PT;
	return longest > MAX_PAGE_UNITS ? Math.ceil(longest / MAX_PAGE_UNITS) : 1;
}

function pdfScale(v: number): string {
	return v.toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
}

function pdfExactColor(hex: string): string {
	const n = Number.parseInt(hex.slice(1), 16);
	return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff].map((c) => pdfScale(c / 255)).join(" ");
}

export function pdfDocument(widthPx: number, heightPx: number, content: string, pageFill?: string): string {
	const unit = pdfUserUnit(widthPx, heightPx);
	const wPt = pdfNum((widthPx * PX_TO_PT) / unit);
	const hPt = pdfNum((heightPx * PX_TO_PT) / unit);
	const scale = unit === 1 ? pdfNum(PX_TO_PT) : pdfScale(PX_TO_PT / unit);
	const page = pageFill === undefined ? "" : `q ${pdfExactColor(pageFill)} rg 0 0 ${wPt} ${hPt} re f Q `;
	const body = `${page}q ${scale} 0 0 ${scale} 0 0 cm ${content} Q`;
	const objects = [
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
		`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wPt} ${hPt}]${unit === 1 ? "" : ` /UserUnit ${unit}`}` +
			" /Contents 4 0 R /Resources << /ExtGState << /GSa 5 0 R >> >> >>",
		`<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
		`<< /Type /ExtGState /ca ${pdfNum(HIGHLIGHTER_ALPHA)} /CA ${pdfNum(HIGHLIGHTER_ALPHA)} >>`,
	];
	let out = "%PDF-1.7\n";
	const offsets: number[] = [];
	objects.forEach((obj, i) => {
		offsets.push(out.length);
		out += `${i + 1} 0 obj\n${obj}\nendobj\n`;
	});
	const startxref = out.length;
	out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	for (const off of offsets) out += `${String(off).padStart(10, "0")} 00000 n \n`;
	out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF\n`;
	return out;
}

export const PDF_PAGE_WHITE = "#ffffff";

export const EXPORT_PAGE_DARK = "#1e1e1e";

export type ExportPage = "white" | "dark" | "theme";

export function normalizeExportPage(raw: unknown): ExportPage {
	return raw === "white" || raw === "dark" ? raw : "theme";
}

export function exportPageNow(raw: unknown): "white" | "dark" {
	const page = normalizeExportPage(raw);
	if (page !== "theme") return page;
	return typeof document !== "undefined" && isDarkTheme(document) ? "dark" : "white";
}

export const PDF_PAGE_DARK = "#2d2d2d";

export type PdfPageAssumption = "auto" | "darken" | "lighten" | "keep";

export type PdfInkColorMode = Extract<PdfPageAssumption, "auto" | "keep">;

export function pdfPageDestination(assumption: PdfPageAssumption): string | null {
	if (assumption === "keep") return null;
	return assumption === "lighten" ? PDF_PAGE_DARK : PDF_PAGE_WHITE;
}

export function normalizePdfPageAssumption(raw: unknown): PdfInkColorMode {
	return raw === "keep" ? "keep" : "auto";
}

export function inkToPdf(
	strokes: readonly InkStroke[],
	destination: string | null = PDF_PAGE_WHITE,
	pageFill?: string
): string {
	const inked = strokes.filter((s) => s.points.length > 0);
	if (inked.length === 0) return "";
	const { x, y, w, h } = inkPageBounds(inked);
	const content = inkPdfContent(inked, h, "GSa", destination);
	return pdfDocument(w, h, x === 0 && y === 0 ? content :
		`q 1 0 0 1 ${pdfNum(-x)} ${pdfNum(y)} cm ${content} Q`, pageFill);
}

export function inkToExportPdf(strokes: readonly InkStroke[], page: unknown): string {
	if (exportPageNow(page) === "white") return inkToPdf(strokes);
	return inkToPdf(strokes, EXPORT_PAGE_DARK, EXPORT_PAGE_DARK);
}
