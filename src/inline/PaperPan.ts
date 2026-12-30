export function foldIntoPitch(v: number, pitch: number): number {
	if (!Number.isFinite(v)) return 0;
	if (!Number.isFinite(pitch) || pitch <= 0) return Math.round(v * 64) / 64;
	const r = v % pitch;
	const folded = r < 0 ? r + pitch : r + 0;
	const snapped = Math.round(folded * 64) / 64;
	return snapped >= pitch ? 0 : snapped;
}

export type PreviewPaperEnd = "settle" | "bounce-end" | "cancel" | "commit" | "unmount" | "note-switch" | "input";

export type PreviewPaperSource = Pick<CSSStyleDeclaration, "getPropertyValue" | "backgroundImage" | "backgroundSize" | "backgroundPosition" |
	"backgroundRepeat" | "backgroundColor" | "backgroundOrigin" | "backgroundClip" | "backgroundAttachment">;

export function previewPaperPitch(cs: Pick<CSSStyleDeclaration, "getPropertyValue">): number | null {
	const text = cs.getPropertyValue("--handwriting-paper-pitch").trim();
	if (!/^(\d+\.?\d*|\.\d+)px$/.test(text)) return null;
	const pitch = Number.parseFloat(text);
	return Number.isFinite(pitch) && pitch > 0 ? pitch : null;
}

export function previewPaperPhase(cs: Pick<CSSStyleDeclaration, "getPropertyValue">, name: "--handwriting-paper-phase" | "--handwriting-paper-phase-x"): number {
	const text = cs.getPropertyValue(name).trim();
	if (!/^-?(\d+\.?\d*|\.\d+)px$/.test(text)) return 0;
	const phase = Number.parseFloat(text);
	return Number.isFinite(phase) ? phase : 0;
}

export function fractionOf(v: number): number {
	if (!Number.isFinite(v) || Math.abs(v - Math.round(v)) < 1e-6) return 0;
	return v - Math.floor(v);
}

export function previewPaperCopyable(cs: Pick<CSSStyleDeclaration, "backgroundImage" | "backgroundAttachment" | "backgroundSize">, pitch: number): boolean {
	const image = cs.backgroundImage.trim();
	if (!image || image === "none") return false;
	const layers = splitLayers(image);
	const attachments = splitLayers(cs.backgroundAttachment);
	const sizes = splitLayers(cs.backgroundSize);
	if (!layers.length || !attachments.length) return false;
	if (!attachments.every(a => a === "local")) return false;
	return layers.every((layer, i) => {
		if (/^repeating-(linear)-gradient\(/.test(layer)) return onPitch(periodOf(layer), pitch);
		if (/^radial-gradient\(/.test(layer)) {
			const size = (sizes[i] ?? sizes[0] ?? "").trim().split(/\s+/);
			return size.length === 2 && onPitch(Number.parseFloat(size[0]!), pitch) && onPitch(Number.parseFloat(size[1]!), pitch);
		}
		return false;
	});
}

function periodOf(layer: string): number {
	const stops = [...layer.matchAll(/(-?\d*\.?\d+)px/g)].map(m => Number(m[1]));
	return stops.length >= 2 ? stops[stops.length - 1]! - stops[0]! : Number.NaN;
}
const onPitch = (v: number, pitch: number) => Number.isFinite(v) && Math.abs(v - pitch) <= 1 / 32;

export function copyPreviewPaperBackground(el: { style: Pick<CSSStyleDeclaration, "backgroundImage" | "backgroundSize" | "backgroundPosition" |
	"backgroundRepeat" | "backgroundColor" | "backgroundOrigin" | "backgroundClip"> }, cs: PreviewPaperSource, extra?: PreviewPaperSource | null): void {
	const join = (a: string, b: string): string => (extra ? `${a}, ${b}` : a);
	el.style.backgroundImage = join(cs.backgroundImage, extra?.backgroundImage ?? "");
	el.style.backgroundSize = join(cs.backgroundSize, extra?.backgroundSize ?? "");
	el.style.backgroundPosition = join(cs.backgroundPosition, extra?.backgroundPosition ?? "");
	el.style.backgroundRepeat = join(copyRepeat(cs), extra ? copyRepeat(extra) : "");
	el.style.backgroundColor = cs.backgroundColor;
	el.style.backgroundOrigin = join(cs.backgroundOrigin, extra?.backgroundOrigin ?? "");
	el.style.backgroundClip = join(cs.backgroundClip, extra?.backgroundClip ?? "");
}

function copyRepeat(cs: PreviewPaperSource): string {
	const sizes = splitLayers(cs.backgroundSize), places = splitLayers(cs.backgroundPosition), repeats = splitLayers(cs.backgroundRepeat);
	const whole = (i: number): boolean => sizes[i % sizes.length] === "auto" && /^0(px|%) 0(px|%)$/.test(places[i % places.length] ?? "");
	return splitLayers(cs.backgroundImage).map((layer, i) => (/^repeating-linear-gradient\(/.test(layer) && whole(i) ? "no-repeat" : repeats[i % repeats.length] ?? "")).join(", ");
}

export function rulePaperLayers(image: string, from: number, to: number): string {
	return splitLayers(image).map(layer => {
		const [start, clear, line, end, more] = [...layer.matchAll(/(-?\d*\.?\d+)px/g)].map(m => Number(m[1]));
		if (!/^repeating-linear-gradient\(/.test(layer) || end === undefined || more !== undefined || clear !== line || !onPitch(end - line!, from)) return layer;
		const edge = `${+Math.max(start!, end - to).toFixed(6)}px`;
		let n = 0;
		return layer.replace(/(-?\d*\.?\d+)px/g, stop => (n++ % 3 ? edge : stop));
	}).join(", ");
}

export function shiftPaperLayers(image: string, position: string, dx: number, dy: number): { image: string; position: string } | null {
	const layers = splitLayers(image), places = splitLayers(position);
	if (!layers.length || !places.length || !Number.isFinite(dx) || !Number.isFinite(dy)) return null;
	const px = (v: number): string => `${+v.toFixed(6)}px`;
	const outLayers: string[] = [], outPlaces: string[] = [];
	for (const [i, layer] of layers.entries()) {
		const place = places[i % places.length]!;
		if (/^repeating-linear-gradient\(/.test(layer)) {
			const turn = /^repeating-linear-gradient\(\s*(to\s+[a-z ]+?|-?[\d.]+[a-z]+)\s*,/.exec(layer)?.[1]?.replace(/\s+/g, " ");
			const axis = turn === undefined || turn === "to bottom" || turn === "180deg" ? "y" : turn === "to right" || turn === "90deg" ? "x" : null;
			if (!axis) return null;
			const d = axis === "x" ? dx : dy;
			outLayers.push(d === 0 ? layer : layer.replace(/(-?\d*\.?\d+)px/g, (_, v: string) => px(Number(v) + d)));
			outPlaces.push(place);
			continue;
		}
		if (!/^radial-gradient\(/.test(layer)) return null;
		const at = /^(-?\d*\.?\d+)px\s+(-?\d*\.?\d+)px$/.exec(place.trim());
		if (!at) return null;
		outLayers.push(layer);
		outPlaces.push(dx === 0 && dy === 0 ? place : `${px(Number(at[1]) + dx)} ${px(Number(at[2]) + dy)}`);
	}
	return { image: outLayers.join(", "), position: outPlaces.join(", ") };
}

export function wholeLength(need: number, unit: number, dpr: number): number {
	if (!(need > 0) || !(unit > 0) || !(dpr > 0)) return Number.isFinite(need) && need > 0 ? need : 0;
	const first = Math.ceil(need / unit - 1e-6);
	for (let n = first; n < first + 8; n++) if (Math.abs(n * dpr - Math.round(n * dpr)) < 1e-6) return n * unit;
	return Math.ceil(need / unit * dpr - 1e-6) / dpr * unit;
}

export function offDevicePx(length: number, ratio: number): number {
	if (!Number.isFinite(length) || !Number.isFinite(ratio) || !(ratio > 0)) return 0;
	const device = length * ratio, over = device - Math.round(device);
	return Math.abs(over) < 1e-3 ? 0 : over / ratio;
}

function splitLayers(value: string): string[] {
	const out: string[] = [];
	let depth = 0, start = 0;
	for (let i = 0; i < value.length; i++) {
		const c = value[i];
		if (c === "(") depth++;
		else if (c === ")") depth = Math.max(0, depth - 1);
		else if (c === "," && depth === 0) { out.push(value.slice(start, i).trim()); start = i + 1; }
	}
	const last = value.slice(start).trim();
	if (last) out.push(last);
	return out;
}
