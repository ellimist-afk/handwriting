/** Line boxes of a PDF text pick and the highlighter strokes that cover them; no viewer and no plugin state. */
import { computeBBox, newStrokeId, type InkPoint, type InkStroke } from "../ink/Stroke";

/** A box in one frame: client px, scroller content px or page units. */
export interface TextRect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

/** A line box on one page, in page units. */
export interface PageLine extends TextRect {
	page: number;
}

/** A page as the pick sees it: its top-left in the rects' frame, and px per page unit. */
export interface PickPage {
	page: number;
	left: number;
	top: number;
	width: number;
	height: number;
	scale: number;
}

/** The fields of a pdf.js text item the line box reads. */
export interface PdfTextItem {
	str?: string;
	transform: readonly number[];
	width: number;
	height: number;
	fontName?: string;
}

/** The fields of a pdf.js font style the line box reads. */
export interface PdfTextStyle {
	ascent?: number;
	descent?: number;
}

const height = (r: TextRect): number => r.bottom - r.top;
const centreY = (r: TextRect): number => (r.top + r.bottom) / 2;

function median(values: number[]): number {
	const s = [...values].sort((a, b) => a - b);
	const mid = s.length >> 1;
	return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** NodeFilter.SHOW_TEXT. */
const SHOW_TEXT = 4;

/** The client rects of the text a range covers, in text-layer text nodes inside `root` only. */
export function pickTextRects(range: Range, root: Element): TextRect[] {
	const doc = root.ownerDocument;
	const top = range.commonAncestorContainer;
	const nodes: Node[] = top.nodeType === 3 ? [top] : [];
	const walker = doc.createTreeWalker(top, SHOW_TEXT);
	for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
	const out: TextRect[] = [];
	for (const node of nodes) {
		if (!range.intersectsNode(node)) continue;
		const layer = node.parentElement?.closest(".textLayer");
		if (!layer || !root.contains(layer)) continue;
		const sub = doc.createRange();
		sub.setStart(node, node === range.startContainer ? range.startOffset : 0);
		sub.setEnd(node, node === range.endContainer ? range.endOffset : (node.textContent ?? "").length);
		if (sub.collapsed) continue;
		for (const r of Array.from(sub.getClientRects())) out.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
	}
	return out;
}

/** One box per visual line, in the order the lines first appear; each line gets the median height. */
export function mergeLines(rects: readonly TextRect[]): TextRect[] {
	const groups: TextRect[][] = [];
	for (const r of rects) {
		if (!(height(r) > 0) || !(r.right - r.left > 0)) continue;
		const group = groups.find((g) => {
			const h = Math.max(height(r), median(g.map(height)));
			const left = Math.min(...g.map((x) => x.left));
			const right = Math.max(...g.map((x) => x.right));
			const gap = Math.max(left - r.right, r.left - right, 0);
			return Math.abs(centreY(r) - median(g.map(centreY))) <= h / 2 && gap <= h;
		});
		if (group) group.push(r);
		else groups.push([r]);
	}
	return groups.map((g) => {
		const h = median(g.map(height));
		const c = median(g.map(centreY));
		return {
			left: Math.min(...g.map((x) => x.left)),
			top: c - h / 2,
			right: Math.max(...g.map((x) => x.right)),
			bottom: c + h / 2,
		};
	});
}

/** Each rect on the page under its centre, in page units, merged into lines per page. */
export function pageLines(rects: readonly TextRect[], pages: readonly PickPage[]): PageLine[] {
	const byPage = new Map<number, TextRect[]>();
	for (const r of rects) {
		const cx = (r.left + r.right) / 2;
		const cy = centreY(r);
		const p = pages.find((q) => cx >= q.left && cx <= q.left + q.width && cy >= q.top && cy <= q.top + q.height);
		if (!p || !(p.scale > 0)) continue;
		const list = byPage.get(p.page) ?? [];
		list.push({
			left: (r.left - p.left) / p.scale,
			top: (r.top - p.top) / p.scale,
			right: (r.right - p.left) / p.scale,
			bottom: (r.bottom - p.top) / p.scale,
		});
		byPage.set(p.page, list);
	}
	const out: PageLine[] = [];
	for (const [page, list] of byPage) for (const line of mergeLines(list)) out.push({ ...line, page });
	return out;
}

/** An upright text item's font box (ascent to descent) in the frame `toView` maps into, `scale` view units per PDF unit. */
export function fontItemBox(
	item: PdfTextItem,
	style: PdfTextStyle | undefined,
	toView: (x: number, y: number) => readonly number[],
	scale: number
): TextRect | null {
	const t = item.transform;
	if (t.length < 6 || Math.abs(t[1]!) > 1e-6 || Math.abs(t[2]!) > 1e-6) return null;
	const fs = Math.hypot(t[2]!, t[3]!);
	const ascent = style?.ascent;
	const descent = style?.descent;
	if (!(fs > 0) || typeof ascent !== "number" || typeof descent !== "number" || !(ascent > descent)) return null;
	const p = toView(t[4]!, t[5]!);
	const x = p[0]!;
	const baseline = p[1]!;
	return {
		left: x,
		top: baseline - ascent * fs * scale,
		right: x + item.width * scale,
		bottom: baseline - descent * fs * scale,
	};
}

/** The line's top and bottom from the font boxes across its middle; the line as it is when none is. */
export function fitLineToFont(line: TextRect, fontBoxes: readonly TextRect[]): TextRect {
	const c = centreY(line);
	const hits = fontBoxes.filter((b) => b.top <= c && b.bottom >= c && b.right > line.left && b.left < line.right);
	if (hits.length === 0) return line;
	return { left: line.left, top: median(hits.map((b) => b.top)), right: line.right, bottom: median(hits.map((b) => b.bottom)) };
}

/** One uniform highlighter stroke per line, as wide as the line is tall, its round ends inside the line. */
export function highlightStrokes(lines: readonly PageLine[], color: string, now: number): InkStroke[] {
	const out: InkStroke[] = [];
	for (const line of lines) {
		const width = height(line);
		if (!(width > 0)) continue;
		const y = centreY(line);
		let x0 = line.left + width / 2;
		let x1 = line.right - width / 2;
		if (x1 < x0) x0 = x1 = (line.left + line.right) / 2;
		const points: InkPoint[] = [
			{ x: x0, y, pressure: 0.5, t: 0 },
			{ x: x1, y, pressure: 0.5, t: 1 },
		];
		out.push({
			id: newStrokeId(),
			tool: "highlighter",
			color,
			width,
			points,
			bbox: computeBBox(points, width * 2),
			createdAt: now,
			widthMode: "uniform",
			page: line.page,
		});
	}
	return out;
}
