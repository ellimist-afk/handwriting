import { ribbonSides, jointIndices, RibbonPt } from "./Ribbon";
import { HIGHLIGHTER_ALPHA } from "./PenStyle";
import { InkStroke } from "./Stroke";
import { normalizeInkColor } from "./InkColor";
import { exportInkColor } from "./InkTheme";
import { ribbonOf } from "./StrokeOutline";

const MARGIN_WORLD = 12;

const num = (v: number) => (Math.round(v * 100) / 100).toString();

function discData(p: RibbonPt): string {
	const r = Math.max(0.125, p.hw);
	return (
		`M ${num(p.x - r)} ${num(p.y)}` +
		` a ${num(r)} ${num(r)} 0 1 0 ${num(r * 2)} 0` +
		` a ${num(r)} ${num(r)} 0 1 0 ${num(-r * 2)} 0 Z`
	);
}

export function strokePathData(stroke: InkStroke): string {
	const ribbon = ribbonOf(stroke);
	if (ribbon.length === 0) return "";
	if (ribbon.length === 1) return discData(ribbon[0]!);
	const { left, right } = ribbonSides(ribbon);
	let d = `M ${num(left[0]!.x)} ${num(left[0]!.y)}`;
	for (let i = 1; i < left.length; i++) d += ` L ${num(left[i]!.x)} ${num(left[i]!.y)}`;
	for (let i = right.length - 1; i >= 0; i--) d += ` L ${num(right[i]!.x)} ${num(right[i]!.y)}`;
	d += " Z";
	return (
		d +
		discData(ribbon[0]!) +
		discData(ribbon[ribbon.length - 1]!) +
		jointIndices(ribbon).map((i) => discData(ribbon[i]!)).join("")
	);
}

export function strokeToSvg(stroke: InkStroke, destination?: string | null): string {
	const color = exportInkColor(
		normalizeInkColor(stroke.tool, stroke.color),
		destination,
		stroke.tool
	);
	const ribbon = ribbonOf(stroke);
	if (ribbon.length === 0) return "";
	const circle = (p: RibbonPt) =>
		`<circle cx="${num(p.x)}" cy="${num(p.y)}" r="${num(Math.max(0.125, p.hw))}"/>`;
	if (ribbon.length === 1) {
		return `<g fill="${color}">${circle(ribbon[0]!)}</g>`;
	}
	const { left, right } = ribbonSides(ribbon);
	let d = `M ${num(left[0]!.x)} ${num(left[0]!.y)}`;
	for (let i = 1; i < left.length; i++) d += ` L ${num(left[i]!.x)} ${num(left[i]!.y)}`;
	for (let i = right.length - 1; i >= 0; i--) d += ` L ${num(right[i]!.x)} ${num(right[i]!.y)}`;
	d += " Z";
	const discs = [
		circle(ribbon[0]!),
		circle(ribbon[ribbon.length - 1]!),
		...jointIndices(ribbon).map((i) => circle(ribbon[i]!)),
	].join("");
	return `<g fill="${color}" fill-rule="nonzero"><path d="${d}"/>${discs}</g>`;
}

export function inkSvgBody(strokes: readonly InkStroke[], destination?: string | null): string {
	const hi = runMarkup(
		inkSvgRuns(strokes.filter((s) => s.tool === "highlighter"), destination)
	);
	const pen = runMarkup(
		inkSvgRuns(strokes.filter((s) => s.tool !== "highlighter"), destination)
	);
	return (hi ? `<g opacity="${HIGHLIGHTER_ALPHA}">${hi}</g>` : "") + pen;
}

export interface InkSvgRun {
	color: string;
	d: string;
}

export function inkSvgLayers(
	strokes: readonly InkStroke[],
	destination?: string | null,
	options?: { penPerStroke?: boolean }
): {
	highlighter: InkSvgRun[];
	pen: InkSvgRun[];
} {
	return {
		highlighter: inkSvgRuns(strokes.filter((s) => s.tool === "highlighter"), destination),
		pen: inkSvgRuns(strokes.filter((s) => s.tool !== "highlighter"), destination, options?.penPerStroke === true),
	};
}

function runMarkup(runs: readonly InkSvgRun[]): string {
	let out = "";
	for (const r of runs) out += `<path fill="${r.color}" fill-rule="nonzero" d="${r.d}"/>`;
	return out;
}

function inkSvgRuns(strokes: readonly InkStroke[], destination?: string | null, perStroke = false): InkSvgRun[] {
	const emitted = (s: InkStroke): string =>
		exportInkColor(normalizeInkColor(s.tool, s.color), destination, s.tool);
	const out: InkSvgRun[] = [];
	let i = 0;
	while (i < strokes.length) {
		const color = emitted(strokes[i]!);
		let d = "";
		do {
			d += strokePathData(strokes[i]!);
			i++;
		} while (!perStroke && i < strokes.length && emitted(strokes[i]!) === color);
		if (d !== "") out.push({ color, d });
	}
	return out;
}

export interface SvgCopyMarker {
	pageId: string;
	stamp?: string;
}

export const COPY_PAGE_ATTR = "data-handwriting-copy";
export const COPY_STAMP_ATTR = "data-handwriting-stamp";

const attrText = (v: string): string =>
	v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function markerAttrs(marker?: SvgCopyMarker): string {
	if (!marker) return "";
	return (
		` ${COPY_PAGE_ATTR}="${attrText(marker.pageId)}"` +
		(marker.stamp !== undefined ? ` ${COPY_STAMP_ATTR}="${attrText(marker.stamp)}"` : "")
	);
}

export function readSvgCopyMarker(text: string): SvgCopyMarker | null {
	const root = /^\s*<svg\b[^>]*>/.exec(text.slice(0, 4096))?.[0];
	if (!root) return null;
	const attr = (name: string): string | undefined => {
		const m = new RegExp(`\\s${name}="([^"]*)"`).exec(root);
		return m ? m[1]!.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&") : undefined;
	};
	const pageId = attr(COPY_PAGE_ATTR);
	if (pageId === undefined) return null;
	const stamp = attr(COPY_STAMP_ATTR);
	return stamp !== undefined ? { pageId, stamp } : { pageId };
}

export function emptyCopySvg(marker: SvgCopyMarker): string {
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0 0" width="0" height="0"${markerAttrs(marker)}></svg>`;
}

export function inkToSvg(strokes: readonly InkStroke[], destination?: string | null, marker?: SvgCopyMarker): string {
	const inked = strokes.filter((s) => s.points.length > 0);
	if (inked.length === 0) return "";
	return svgDocument(inked, inkSvgBody(inked, destination), marker);
}

export async function inkToSvgSliced(
	strokes: readonly InkStroke[],
	marker: SvgCopyMarker,
	pause: () => Promise<boolean>,
	sliceMs = 4,
	now: () => number = () => performance.now(),
	box?: SvgViewBox
): Promise<string | null> {
	const inked = strokes.filter((s) => s.points.length > 0);
	if (inked.length === 0) return box ? svgDocument(inked, "", marker, box) : "";
	let since = now();
	const step = async (): Promise<boolean> => {
		if (now() - since < sliceMs) return true;
		const go = await pause();
		since = now();
		return go;
	};
	const hiRuns = await inkSvgRunsSliced(inked.filter((s) => s.tool === "highlighter"), step);
	if (hiRuns === null) return null;
	const penRuns = await inkSvgRunsSliced(inked.filter((s) => s.tool !== "highlighter"), step);
	if (penRuns === null) return null;
	const hi = runMarkup(hiRuns);
	const body = (hi ? `<g opacity="${HIGHLIGHTER_ALPHA}">${hi}</g>` : "") + runMarkup(penRuns);
	return svgDocument(inked, body, marker, box);
}

async function inkSvgRunsSliced(strokes: readonly InkStroke[], step: () => Promise<boolean>): Promise<InkSvgRun[] | null> {
	const emitted = (s: InkStroke): string => exportInkColor(normalizeInkColor(s.tool, s.color), undefined, s.tool);
	const out: InkSvgRun[] = [];
	let i = 0;
	while (i < strokes.length) {
		const color = emitted(strokes[i]!);
		let d = "";
		do {
			d += strokePathData(strokes[i]!);
			i++;
			if (!(await step())) return null;
		} while (i < strokes.length && emitted(strokes[i]!) === color);
		if (d !== "") out.push({ color, d });
	}
	return out;
}

export interface SvgViewBox {
	x: number;
	y: number;
	width: number;
	height: number;
}

function svgDocument(inked: readonly InkStroke[], body: string, marker?: SvgCopyMarker, box?: SvgViewBox): string {
	if (box) {
		const bw = num(box.width);
		const bh = num(box.height);
		return (
			`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${num(box.x)} ${num(box.y)} ${bw} ${bh}"` +
			` width="${bw}" height="${bh}"${markerAttrs(marker)}>${body}</svg>`
		);
	}
	let x0 = Infinity;
	let y0 = Infinity;
	let x1 = -Infinity;
	let y1 = -Infinity;
	for (const s of inked) {
		x0 = Math.min(x0, s.bbox.x);
		y0 = Math.min(y0, s.bbox.y);
		x1 = Math.max(x1, s.bbox.x + s.bbox.width);
		y1 = Math.max(y1, s.bbox.y + s.bbox.height);
	}
	x0 -= MARGIN_WORLD;
	y0 -= MARGIN_WORLD;
	x1 += MARGIN_WORLD;
	y1 += MARGIN_WORLD;
	const w = num(x1 - x0);
	const h = num(y1 - y0);
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${num(x0)} ${num(y0)} ${w} ${h}"` +
		` width="${w}" height="${h}"${markerAttrs(marker)}>${body}</svg>`
	);
}
