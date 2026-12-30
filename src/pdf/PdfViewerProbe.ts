export interface ProbedPage {
	pageNumber: number;
	widthPx: number;
	heightPx: number;
	topPx: number;
	leftPx: number;
	hasCanvas: boolean;
	canvasBox: { leftPx: number; topPx: number; widthPx: number; heightPx: number } | null;
}

export interface ProbedViewer {
	scroller: HTMLElement;
	scaleFactor: number | null;
	scaleSource: string;
	pages: ProbedPage[];
}

const SCROLLER_SELECTORS = [
	".pdf-viewer-container",
	".pdfViewer",
	"#viewerContainer",
	".pdf-content-container",
] as const;

const PAGE_SELECTOR = "div.page[data-page-number]";

const num = (v: unknown): number | null => {
	const n = typeof v === "string" ? Number.parseFloat(v) : typeof v === "number" ? v : NaN;
	return Number.isFinite(n) ? n : null;
};

export function findScaleFactor(
	from: HTMLElement,
	win: Window
): { value: number | null; source: string } {
	let el: HTMLElement | null = from;
	let hops = 0;
	while (el && hops < 8) {
		const raw = win.getComputedStyle(el).getPropertyValue("--scale-factor");
		const v = num(raw.trim());
		if (v !== null) {
			return { value: v, source: `${el.tagName.toLowerCase()}.${el.className || "(no class)"}` };
		}
		el = el.parentElement;
		hops++;
	}
	return { value: null, source: "(not set on any ancestor)" };
}

export function viewerCanvasOf(pageEl: HTMLElement): HTMLCanvasElement | null {
	const all = [...pageEl.querySelectorAll<HTMLCanvasElement>("canvas:not(.handwriting-pdf-ink)")];
	for (let i = all.length - 1; i >= 0; i--) {
		const c = all[i]!;
		if (!c.hidden) return c;
	}
	return null;
}

export function wholePageCanvasOf(pageEl: HTMLElement): HTMLCanvasElement | null {
	const all = [...pageEl.querySelectorAll<HTMLCanvasElement>("canvas:not(.handwriting-pdf-ink)")];
	for (let i = all.length - 1; i >= 0; i--) {
		const c = all[i]!;
		if (c.hidden || c.offsetParent !== pageEl) continue;
		if (
			c.offsetLeft <= 1 &&
			c.offsetTop <= 1 &&
			c.offsetLeft + c.clientWidth >= pageEl.clientWidth - 1 &&
			c.offsetTop + c.clientHeight >= pageEl.clientHeight - 1
		)
			return c;
	}
	return null;
}

export function pageDrawFinished(pageEl: HTMLElement): boolean {
	return !pageEl.classList.contains("loadingIcon");
}

const SHADE_SAMPLE = 256;

export function readCanvasDark(canvas: HTMLCanvasElement): boolean | null {
	const made: HTMLCanvasElement[] = [];
	try {
		const w = canvas.width;
		const h = canvas.height;
		if (!(w > 0 && h > 0)) return null;
		const sw = Math.min(SHADE_SAMPLE, w);
		const sh = Math.min(SHADE_SAMPLE, h);
		const sample = createEl("canvas");
		made.push(sample);
		sample.width = sw;
		sample.height = sh;
		const ctx = sample.getContext("2d");
		if (!ctx) return null;
		ctx.fillStyle = "#ffffff";
		ctx.fillRect(0, 0, sw, sh);
		ctx.imageSmoothingEnabled = true;
		ctx.imageSmoothingQuality = "medium";
		ctx.drawImage(canvas, 0, 0, w, h, 0, 0, sw, sh);
		const px = ctx.getImageData(0, 0, sw, sh).data;
		let sum = 0;
		for (let i = 0; i < px.length; i += 4) sum += 0.2126 * px[i]! + 0.7152 * px[i + 1]! + 0.0722 * px[i + 2]!;
		return sum / (sw * sh) < 127.5;
	} catch {
		return null;
	} finally {
		for (const c of made) {
			c.width = 0;
			c.height = 0;
		}
	}
}

export function canvasBoxOf(
	pageEl: HTMLElement
): { leftPx: number; topPx: number; widthPx: number; heightPx: number } | null {
	const c = viewerCanvasOf(pageEl);
	if (!c) return null;
	if (c.offsetParent !== pageEl) return null;
	return {
		leftPx: c.offsetLeft,
		topPx: c.offsetTop,
		widthPx: c.clientWidth,
		heightPx: c.clientHeight,
	};
}

export function findScroller(root: HTMLElement): { el: HTMLElement | null; matched: string } {
	for (const sel of SCROLLER_SELECTORS) {
		const el = root.querySelector<HTMLElement>(sel);
		if (el) return { el, matched: sel };
	}
	return { el: null, matched: "(none matched)" };
}

export function probeViewer(root: HTMLElement, win: Window): ProbedViewer | null {
	const { el: scroller } = findScroller(root);
	if (!scroller) return null;
	const pageEls = Array.from(scroller.querySelectorAll<HTMLElement>(PAGE_SELECTOR));
	const first = pageEls[0];
	const scale = first
		? findScaleFactor(first, win)
		: { value: null, source: "(no page rendered)" };
	return {
		scroller,
		scaleFactor: scale.value,
		scaleSource: scale.source,
		pages: pageEls.map((el) => ({
			pageNumber: num(el.getAttribute("data-page-number")) ?? 0,
			widthPx: el.clientWidth,
			heightPx: el.clientHeight,
			topPx: el.offsetTop + el.clientTop,
			leftPx: el.offsetLeft + el.clientLeft,
			hasCanvas: el.querySelector("canvas:not(.handwriting-pdf-ink)") !== null,
			canvasBox: canvasBoxOf(el),
		})),
	};
}

export function probeInternalPath(view: unknown): string {
	const step = (obj: unknown, key: string): unknown =>
		obj !== null && typeof obj === "object" ? (obj as Record<string, unknown>)[key] : undefined;
	const path: string[] = [];
	let cur: unknown = view;
	for (const key of ["viewer", "child", "pdfViewer"]) {
		cur = step(cur, key);
		if (cur === undefined || cur === null) return `${path.join(".") || "view"} -> ${key}: absent`;
		path.push(key);
	}
	const cs = step(cur, "currentScale");
	return `view.${path.join(".")} present; currentScale ${typeof cs === "number" ? cs : "absent"}`;
}

export async function readPdfPageSize(view: unknown, root: HTMLElement, pageNumber: number): Promise<{ wPt: number; hPt: number } | null> {
	try {
		const step = (obj: unknown, key: string): unknown =>
			obj !== null && typeof obj === "object" ? (obj as Record<string, unknown>)[key] : undefined;
		if (step(view, "containerEl") !== root) return null;
		const app = step(step(step(view, "viewer"), "child"), "pdfViewer");
		const doc = (step(step(app, "pdfViewer"), "pdfDocument") ?? step(app, "pdfDocument")) as
			| { getPage?: (n: number) => Promise<{ getViewport(o: { scale: number }): { width: number; height: number } }> }
			| null
			| undefined;
		if (typeof doc?.getPage !== "function") return null;
		const { width, height } = (await doc.getPage(pageNumber)).getViewport({ scale: 1 });
		return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? { wPt: width, hPt: height } : null;
	} catch {
		return null;
	}
}

export function readViewTurn(view: unknown, root: HTMLElement): number | null {
	try {
		const step = (obj: unknown, key: string): unknown =>
			obj !== null && typeof obj === "object" ? (obj as Record<string, unknown>)[key] : undefined;
		if (step(view, "containerEl") !== root) return null;
		let cur: unknown = view;
		for (const key of ["viewer", "child", "pdfViewer", "pdfViewer"]) {
			cur = step(cur, key);
			if (cur === undefined || cur === null) return null;
		}
		const deg = step(cur, "pagesRotation");
		if (typeof deg !== "number" || !Number.isFinite(deg)) return null;
		const turn = ((deg % 360) + 360) % 360;
		return turn === 0 || turn === 90 || turn === 180 || turn === 270 ? turn : null;
	} catch {
		return null;
	}
}
