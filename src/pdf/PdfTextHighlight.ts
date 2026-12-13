/** The PDF text pick's bar, line boxes and highlight write: PdfInkController methods, installed on its prototype at load. */
import { tl } from "../i18n/tl";
import { getInkColorHex } from "../ink/InkColor";
import { getInlineEraserMode, getInlineLassoMode, getInlinePanMode, getInlineSpaceMode, getInlineTool } from "../inline/InkOverlay";
import { installMethods } from "../inline/InstallMethods";
import { mouseInkEnabled } from "../inline/MouseInk";
import { penInkEnabled } from "../inline/PenInk";
import { runDetached } from "../util/Detached";
import { PdfTextBar, TEXT_PAGE_SELECTOR, type TextBarPick } from "./PdfTextBar";
import {
	fitLineToFont,
	fontItemBox,
	highlightStrokes,
	mergeLines,
	pageLines,
	pickTextRects,
	type PageLine,
	type PdfTextItem,
	type PdfTextStyle,
	type PickPage,
	type TextRect,
} from "./PdfTextLines";
import type { PdfInkController } from "./PdfInkController";

declare module "./PdfInkController" {
	interface PdfInkController {
		mountTextBar(): () => void;
		textBar(): PdfTextBar | null;
		peelTextBarEscape(ev: KeyboardEvent): boolean;
		textInkTakes(ev: PointerEvent): boolean;
		textPickRanges(): Range[];
		textPickClientRects(): TextRect[];
		hasTextPick(): boolean;
		textBarPick(): TextBarPick | null;
		textPickLines(): PageLine[] | null;
		highlightTextSelection(): Promise<boolean>;
		copyTextSelection(): void;
	}
}

/** One page's text as pdf.js reads it: items, font styles, and the page's upright scale-1 frame. */
export interface PdfPageText {
	items: readonly PdfTextItem[];
	styles: Readonly<Record<string, PdfTextStyle>>;
	toView: (x: number, y: number) => readonly number[];
	width: number;
	/** The page's own turn in its frame; a turned page keeps its client-rect boxes. */
	rotation?: number;
}

export type PdfTextSource = (pageNumber: number) => Promise<PdfPageText | null>;

const bars = new WeakMap<PdfInkController, PdfTextBar>();
const kept = new WeakMap<PdfInkController, Range>();
const textSources = new WeakMap<PdfInkController, PdfTextSource>();
const highlighting = new WeakSet<PdfInkController>();

/** Where this controller reads a page's pdf.js text from; with none, a line keeps its client-rect box. */
export function setPdfTextSource(controller: PdfInkController, source: PdfTextSource): void {
	textSources.set(controller, source);
}

/** A page's text from the leaf's pdf.js viewer, or null when any step is missing. */
export async function readPdfPageText(view: unknown, root: HTMLElement, pageNumber: number): Promise<PdfPageText | null> {
	const step = (obj: unknown, key: string): unknown =>
		obj !== null && typeof obj === "object" ? (obj as Record<string, unknown>)[key] : undefined;
	if (step(view, "containerEl") !== root) return null;
	let viewer: unknown = view;
	for (const key of ["viewer", "child", "pdfViewer", "pdfViewer"]) {
		viewer = step(viewer, key);
		if (viewer === undefined || viewer === null) return null;
	}
	const getPageView = step(viewer, "getPageView");
	if (typeof getPageView !== "function") return null;
	const page = step((getPageView as (i: number) => unknown).call(viewer, pageNumber - 1), "pdfPage") as
		| {
				getViewport?: (o: { scale: number }) => {
					width: number;
					rotation?: number;
					convertToViewportPoint(x: number, y: number): number[];
				};
				getTextContent?: () => Promise<{ items: unknown[]; styles?: Record<string, PdfTextStyle> }>;
		  }
		| undefined;
	if (typeof page?.getViewport !== "function" || typeof page.getTextContent !== "function") return null;
	const vp = page.getViewport({ scale: 1 });
	const content = await page.getTextContent();
	const items = content.items.filter(
		(it): it is PdfTextItem => Array.isArray((it as PdfTextItem).transform) && typeof (it as PdfTextItem).width === "number"
	);
	return {
		items,
		styles: content.styles ?? {},
		toView: (x, y) => vp.convertToViewportPoint(x, y),
		width: vp.width,
		rotation: vp.rotation ?? 0,
	};
}

/** Every item's font box on a page, in page units (`unit` page units per scale-1 viewport unit). */
function fontBoxes(text: PdfPageText, unit: number): TextRect[] {
	const out: TextRect[] = [];
	if ((text.rotation ?? 0) % 360 !== 0) return out;
	const toPage = (x: number, y: number): number[] => text.toView(x, y).map((v) => v * unit);
	for (const item of text.items) {
		const box = fontItemBox(item, item.fontName === undefined ? undefined : text.styles[item.fontName], toPage, unit);
		if (box) out.push(box);
	}
	return out;
}

/** The tool state a pick in the strip changes. */
function textToolKey(): string {
	return [getInlineTool(), getInlineEraserMode(), getInlineLassoMode(), getInlineSpaceMode(), getInlinePanMode(), mouseInkEnabled(), penInkEnabled()].join("|");
}

const boxOf = (el: Element): TextRect => {
	const r = el.getBoundingClientRect();
	return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
};

	function mountTextBar(this: PdfInkController): () => void {
		const doc = this.root.ownerDocument as Document | undefined;
		if (typeof doc?.addEventListener !== "function") return () => {};
		const bar = new PdfTextBar({
			root: this.root,
			win: () => this.win,
			pickLive: () => this.textSelectionLive(),
			pick: () => this.textBarPick(),
			inkTakes: (ev) => this.textInkTakes(ev),
			toolKey: textToolKey,
			copy: () => this.copyTextSelection(),
			highlight: () => runDetached(this.highlightTextSelection(), "highlight the PDF text"),
		});
		bars.set(this, bar);
		const unbind = bar.attach();
		// The pick is kept while the selection sits in a dialog, so the palette's command still finds it.
		const keep = (): void => {
			if (bar.pressing) return;
			const sel = this.win.getSelection?.();
			if (this.textSelectionLive()) {
				if (sel && sel.rangeCount > 0) kept.set(this, sel.getRangeAt(0).cloneRange());
				return;
			}
			const anchor = sel?.anchorNode ?? null;
			const at = anchor === null ? null : anchor.nodeType === 1 ? (anchor as Element) : anchor.parentElement;
			if (!at || this.root.contains(at) || at.closest(".modal-container") === null) kept.delete(this);
		};
		doc.addEventListener("selectionchange", keep);
		return () => {
			doc.removeEventListener("selectionchange", keep);
			unbind();
			bars.delete(this);
			kept.delete(this);
		};
	}

	function textBar(this: PdfInkController): PdfTextBar | null {
		return bars.get(this) ?? null;
	}

	function peelTextBarEscape(this: PdfInkController, ev: KeyboardEvent): boolean {
		return bars.get(this)?.peelEscape(ev) ?? false;
	}

	/** Does this pointer draw ink here, so its lift is not a text pick? */
	function textInkTakes(this: PdfInkController, ev: PointerEvent): boolean {
		if (ev.pointerType === "mouse") return mouseInkEnabled() || (this.router?.mouseActsAsPen(ev) ?? false);
		if (ev.pointerType === "pen") return penInkEnabled();
		return false;
	}

	/** The live pick's ranges, else the one kept while focus went elsewhere and still on this pane. */
	function textPickRanges(this: PdfInkController): Range[] {
		if (this.textSelectionLive()) {
			const sel = this.win.getSelection()!;
			const out: Range[] = [];
			for (let i = 0; i < sel.rangeCount; i++) out.push(sel.getRangeAt(i));
			return out;
		}
		const k = kept.get(this);
		return k && k.startContainer.isConnected && this.root.contains(k.startContainer) ? [k] : [];
	}

	function textPickClientRects(this: PdfInkController): TextRect[] {
		return this.textPickRanges().flatMap((r) => pickTextRects(r, this.root));
	}

	function hasTextPick(this: PdfInkController): boolean {
		return this.textPickClientRects().length > 0;
	}

	/** The pick's first and last lines and their pages, in client px, for the bar. */
	function textBarPick(this: PdfInkController): TextBarPick | null {
		const lines = mergeLines(this.textPickClientRects());
		if (lines.length === 0) return null;
		const pages = Array.from(this.root.querySelectorAll(TEXT_PAGE_SELECTOR));
		const pageOf = (line: TextRect): Element | null => {
			const cx = (line.left + line.right) / 2;
			const cy = (line.top + line.bottom) / 2;
			return pages.find((p) => {
				const r = p.getBoundingClientRect();
				return cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom;
			}) ?? null;
		};
		const first = lines[0]!;
		const last = lines[lines.length - 1]!;
		const firstPage = pageOf(first);
		const lastPage = pageOf(last);
		if (!firstPage || !lastPage) return null;
		return { first, last, firstPage: boxOf(firstPage), lastPage: boxOf(lastPage), page: lastPage };
	}

	/** The pick's lines in page units, one per visual line per page; null with no pick or no viewer. */
	function textPickLines(this: PdfInkController): PageLine[] | null {
		const rects = this.textPickClientRects();
		if (rects.length === 0) return null;
		const probed = this.probe();
		if (!probed || probed.scaleFactor === null) return null;
		const fallback = probed.scaleFactor;
		const sr = probed.scroller.getBoundingClientRect();
		const dx = sr.left - probed.scroller.scrollLeft;
		const dy = sr.top - probed.scroller.scrollTop;
		const pages: PickPage[] = probed.pages.map((p) => ({
			page: p.pageNumber,
			left: p.leftPx + dx,
			top: p.topPx + dy,
			width: p.widthPx,
			height: p.heightPx,
			scale: this.scaleFor(
				{ pageNumber: p.pageNumber, leftPx: p.leftPx, topPx: p.topPx, widthPx: p.widthPx, heightPx: p.heightPx },
				fallback
			),
		}));
		const lines = pageLines(rects, pages);
		return lines.length > 0 ? lines : null;
	}

	/** Highlight the pick: one highlighter stroke per line, one undo step; false when there is nothing to highlight. */
	async function highlightTextSelection(this: PdfInkController): Promise<boolean> {
		const id = this.documentId();
		if (!id) {
			this.notifyUnidentified();
			return true;
		}
		const lines = this.textPickLines();
		if (!lines) return false;
		const turn = this.viewTurn();
		if ((turn !== null && turn !== 0) || lines.some((l) => this.rotated.has(l.page))) {
			this.notify(tl("Handwriting: ink on a rotated PDF page is not supported"));
			return true;
		}
		// One highlight in flight per controller: a second call while pdf.js reads the text writes nothing.
		if (highlighting.has(this)) return true;
		highlighting.add(this);
		try {
			const probed = this.probe();
			const source = textSources.get(this);
			const fitted: PageLine[] = [];
			for (const page of new Set(lines.map((l) => l.page))) {
				const text = source ? await source(page).catch(() => null) : null;
				const box = probed?.pages.find((p) => p.pageNumber === page);
				const scale = box && probed?.scaleFactor ? this.scaleFor({ pageNumber: page, leftPx: box.leftPx, topPx: box.topPx, widthPx: box.widthPx, heightPx: box.heightPx }, probed.scaleFactor) : 0;
				const unit = text && box && scale > 0 && text.width > 0 ? box.widthPx / scale / text.width : 0;
				const boxes = text && unit > 0 ? fontBoxes(text, unit) : [];
				for (const l of lines) if (l.page === page) fitted.push({ ...fitLineToFont(l, boxes), page });
			}
			// The pane closed or moved to another document while pdf.js read the text.
			if (!this.mounted || this.documentId() !== id) return true;
			const strokes = highlightStrokes(fitted, getInkColorHex("highlighter"), Date.now());
			if (strokes.length === 0) return false;
			if (!this.emit({ type: "add", path: id, strokes })) return true;
			kept.delete(this);
			this.win.getSelection?.()?.removeAllRanges();
			this.refreshStrip();
			this.refresh();
			return true;
		} finally {
			highlighting.delete(this);
		}
	}

	function copyTextSelection(this: PdfInkController): void {
		const text = this.textSelectionLive()
			? (this.win.getSelection()?.toString() ?? "")
			: this.textPickRanges().map((r) => r.toString()).join("\n");
		const clip = this.win.navigator?.clipboard;
		if (text !== "" && clip) runDetached(clip.writeText(text), "copy the PDF text");
	}

export function installPdfTextHighlight(proto: PdfInkController): void {
	installMethods(proto, {
		mountTextBar,
		textBar,
		peelTextBarEscape,
		textInkTakes,
		textPickRanges,
		textPickClientRects,
		hasTextPick,
		textBarPick,
		textPickLines,
		highlightTextSelection,
		copyTextSelection,
	});
}
