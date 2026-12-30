const MIN_SCALE = 0.05;
const MAX_SCALE = 20;

export interface ScaleInputs {
	visualWidth: number;
	layoutWidth: number;
	cmScaleX?: number;
}

export function effectiveScale(inputs: ScaleInputs): number {
	const { visualWidth, layoutWidth, cmScaleX } = inputs;
	if (
		Number.isFinite(visualWidth) &&
		Number.isFinite(layoutWidth) &&
		layoutWidth > 0 &&
		visualWidth > 0
	) {
		return clampScale(visualWidth / layoutWidth);
	}
	if (cmScaleX !== undefined && Number.isFinite(cmScaleX) && cmScaleX > 0) {
		return clampScale(cmScaleX);
	}
	return 1;
}

export function clampScale(scale: number): number {
	if (!Number.isFinite(scale) || scale <= 0) return 1;
	return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

export function validCameraScale(scale: number, width = 1, height = 1): boolean {
	return Number.isFinite(scale) && scale > 0 && Number.isFinite(1 / scale) &&
		Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0 &&
		Number.isFinite(width / scale) && Number.isFinite(height / scale) &&
		width / scale <= Number.MAX_SAFE_INTEGER && height / scale <= Number.MAX_SAFE_INTEGER &&
		Number.isFinite(width * scale) && Number.isFinite(height * scale) &&
		width * scale <= Number.MAX_SAFE_INTEGER && height * scale <= Number.MAX_SAFE_INTEGER;
}

export function ownedEffectiveScale(inputs: ScaleInputs, owned: number): number | null {
	if (!validCameraScale(owned) || !Number.isFinite(inputs.visualWidth) ||
		!Number.isFinite(inputs.layoutWidth) || inputs.visualWidth <= 0 || inputs.layoutWidth <= 0) return null;
	const combined = inputs.visualWidth / inputs.layoutWidth;
	const external = combined / owned;
	if (!validCameraScale(combined) || external < MIN_SCALE || external > MAX_SCALE) return null;
	return combined;
}

export function rasterScale(measured: number, owned: number, epsilon: number): number {
	if (!validCameraScale(owned) || !Number.isFinite(measured) || measured <= 0) return measured;
	return Math.abs(measured / owned - 1) <= epsilon ? owned : measured;
}

function coherentScale(scale: number): number {
	return Number.isFinite(scale) && scale > 0 && Number.isFinite(1 / scale) ? scale : 1;
}

export function visualToNote(distance: number, scale: number): number {
	return distance / coherentScale(scale);
}

export function noteToVisual(distance: number, scale: number): number {
	return distance * coherentScale(scale);
}

export const MAX_ZOOM_BACKING = 8;

export const MAX_BACKING_AREA = 10_000_000;

export const MAX_DESKTOP_BACKING_AREA = 16_000_000;

export function canvasLayerBox(cssW: number, cssH: number, cssScale: number, hostZoom = false): { width: number; height: number; transform: string } {
	const k = Number.isFinite(cssScale) && cssScale > 0 && cssScale < 1 ? cssScale : 1;
	if (k === 1 || hostZoom) return { width: cssW, height: cssH, transform: "" };
	return { width: cssW * k, height: cssH * k, transform: `scale(${1 / k})` };
}

export function backingScale(
	dpr: number,
	scale: number,
	layoutW = 0,
	layoutH = 0,
	mobile = false
): number {
	const d = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
	let b = d * Math.min(coherentScale(scale), MAX_ZOOM_BACKING);
	if (layoutW > 0 && layoutH > 0 && Number.isFinite(layoutW) && Number.isFinite(layoutH)) {
		const area = layoutW * b * layoutH * b;
		const budget = mobile ? MAX_BACKING_AREA : MAX_DESKTOP_BACKING_AREA;
		if (area > budget) {
			const trimmed = Math.sqrt(budget / (layoutW * layoutH));
			b = mobile ? trimmed : Math.max(d * Math.min(1, coherentScale(scale)), trimmed);
		}
	}
	return b > 0 && Number.isFinite(b) ? b : 1;
}

export function fontZoomFactor(currentFontPx: number, referenceFontPx: number): number {
	if (!Number.isFinite(currentFontPx) || currentFontPx <= 0) return 1;
	if (!Number.isFinite(referenceFontPx) || referenceFontPx <= 0) return 1;
	const r = currentFontPx / referenceFontPx;
	if (!Number.isFinite(r) || r <= 0) return 1;
	return Math.min(Math.max(r, MIN_SCALE), MAX_SCALE);
}

const zoomRectAnswers = new WeakMap<object, boolean>();
export function zoomScalesClientRects(win: Window | undefined): boolean | null {
	if (!win) return null;
	const kept = zoomRectAnswers.get(win);
	if (kept !== undefined) return kept;
	let answer: boolean | null = null;
	try {
		const doc = win.document, body = doc?.body;
		if (!body || typeof (win as { createDiv?: unknown }).createDiv !== "function") return null;
		const box = (zoom: string): HTMLElement => {
			const el = (win as Window & { createDiv(): HTMLDivElement }).createDiv();
			el.style.cssText = `position:absolute;left:-10000px;top:0;width:100px;height:1px;zoom:${zoom};visibility:hidden;pointer-events:none`;
			body.appendChild(el);
			return el;
		};
		const one = box("1"), two = box("2");
		try {
			const w1 = one.getBoundingClientRect().width, w2 = two.getBoundingClientRect().width;
			const ratio = w1 > 0 && w2 > 0 ? w2 / w1 : NaN;
			if (ratio > 1.5 && ratio < 2.5) answer = true;
			else if (ratio > 0.5 && ratio < 1.5) answer = false;
		} finally {
			one.remove();
			two.remove();
		}
	} catch {
		return null;
	}
	if (answer !== null) zoomRectAnswers.set(win, answer);
	return answer;
}
