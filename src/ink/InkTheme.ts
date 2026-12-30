import { InkTool } from "./Stroke";

const LIGHT_INK = "#E6E6E6";

const LIGHT_INK_RGB: readonly [number, number, number] = [230, 230, 230];

export const DARK_MAX_LUMINANCE = 0.10;
const NEUTRAL_SPREAD = 0.12;

interface ParsedColor {
	r: number;
	g: number;
	b: number;
	alphaHex: string | null;
	alphaNum: number | null;
}

const HEX_RE = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNC_RE = /^rgba?\(([^)]*)\)$/i;

function hexPair(s: string): number {
	return parseInt(s, 16);
}

function parseColor(input: string): ParsedColor | null {
	const s = input.trim();
	if (s === "") return null;
	if (HEX_RE.test(s)) {
		const body = s.slice(1);
		if (body.length <= 4) {
			return {
				r: hexPair(body[0]! + body[0]!),
				g: hexPair(body[1]! + body[1]!),
				b: hexPair(body[2]! + body[2]!),
				alphaHex: body.length === 4 ? body[3]! + body[3]! : null,
				alphaNum: null,
			};
		}
		return {
			r: hexPair(body.slice(0, 2)),
			g: hexPair(body.slice(2, 4)),
			b: hexPair(body.slice(4, 6)),
			alphaHex: body.length === 8 ? body.slice(6, 8) : null,
			alphaNum: null,
		};
	}
	const m = FUNC_RE.exec(s);
	if (!m) return null;
	const parts = m[1]!
		.replace(/\//g, " ")
		.split(/[\s,]+/)
		.filter((p) => p !== "");
	if (parts.length !== 3 && parts.length !== 4) return null;
	const chans: number[] = [];
	for (let i = 0; i < 3; i++) {
		const p = parts[i]!;
		if (p.endsWith("%")) return null;
		const n = Number(p);
		if (!Number.isFinite(n)) return null;
		chans.push(Math.min(255, Math.max(0, Math.round(n))));
	}
	let alphaNum: number | null = null;
	if (parts.length === 4) {
		const a = parts[3]!;
		const n = a.endsWith("%") ? Number(a.slice(0, -1)) / 100 : Number(a);
		if (!Number.isFinite(n)) return null;
		alphaNum = Math.min(1, Math.max(0, n));
	}
	return { r: chans[0]!, g: chans[1]!, b: chans[2]!, alphaHex: null, alphaNum };
}

export function isOpaqueInkColor(css: string): boolean {
	const p = parseColor(css);
	return p !== null && (p.alphaNum === null || p.alphaNum === 1) && (p.alphaHex === null || p.alphaHex.toLowerCase() === "ff");
}

function channel(v: number): number {
	const c = v / 255;
	return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(r: number, g: number, b: number): number {
	return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function isNeutral(p: ParsedColor): boolean {
	const max = Math.max(p.r, p.g, p.b);
	const min = Math.min(p.r, p.g, p.b);
	return (max - min) / 255 <= NEUTRAL_SPREAD;
}

function painted(p: ParsedColor, hex: string, rgb: readonly [number, number, number]): string {
	if (p.alphaHex !== null) return hex + p.alphaHex;
	if (p.alphaNum !== null && p.alphaNum < 1) {
		return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${p.alphaNum})`;
	}
	return hex;
}

function compute(color: string, dark: boolean): string {
	if (!dark) return color;
	const p = parseColor(color);
	if (p === null) return color;
	if (!isNeutral(p)) return color;
	const lum = relativeLuminance(p.r, p.g, p.b);
	return lum < DARK_MAX_LUMINANCE ? painted(p, LIGHT_INK, LIGHT_INK_RGB) : color;
}

const darkCache = new Map<string, string>();
const lightCache = new Map<string, string>();
const CACHE_CAP = 512;

export function resolveInkColor(color: string, dark: boolean): string {
	const cache = dark ? darkCache : lightCache;
	const hit = cache.get(color);
	if (hit !== undefined) return hit;
	const out = compute(color, dark);
	if (cache.size < CACHE_CAP) cache.set(color, out);
	return out;
}

export const EXPORT_MIN_CONTRAST = 3;

const CONTRAST_MARGIN = 0.05;

const LIGHT_PAGE_NEUTRAL_INK = "#000000";
const LIGHT_PAGE_NEUTRAL_INK_RGB: readonly [number, number, number] = [0, 0, 0];

export function contrastRatio(lumA: number, lumB: number): number {
	const hi = Math.max(lumA, lumB);
	const lo = Math.min(lumA, lumB);
	return (hi + 0.05) / (lo + 0.05);
}

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
	const rn = r / 255;
	const gn = g / 255;
	const bn = b / 255;
	const max = Math.max(rn, gn, bn);
	const min = Math.min(rn, gn, bn);
	const l = (max + min) / 2;
	const d = max - min;
	if (d === 0) return { h: 0, s: 0, l };
	const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
	const h =
		max === rn
			? ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6
			: max === gn
				? ((bn - rn) / d + 2) / 6
				: ((rn - gn) / d + 4) / 6;
	return { h, s, l };
}

function hueChannel(p: number, q: number, t: number): number {
	const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
	if (x < 1 / 6) return p + (q - p) * 6 * x;
	if (x < 1 / 2) return q;
	if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
	return p;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
	if (s === 0) {
		const v = Math.round(l * 255);
		return [v, v, v];
	}
	const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
	const p = 2 * l - q;
	return [
		Math.round(hueChannel(p, q, h + 1 / 3) * 255),
		Math.round(hueChannel(p, q, h) * 255),
		Math.round(hueChannel(p, q, h - 1 / 3) * 255),
	];
}

function hexOf(r: number, g: number, b: number): string {
	const two = (v: number) => v.toString(16).padStart(2, "0");
	return `#${two(r)}${two(g)}${two(b)}`;
}

export function readableInkColor(
	color: string,
	destination: string,
	tool: InkTool = "pen"
): string {
	if (tool === "highlighter") return color;
	const p = parseColor(color);
	if (p === null) return color;
	const d = parseColor(destination);
	if (d === null) return color;
	const destLum = relativeLuminance(d.r, d.g, d.b);
	if (contrastRatio(relativeLuminance(p.r, p.g, p.b), destLum) >= EXPORT_MIN_CONTRAST) {
		return color;
	}
	const { h, s, l } = rgbToHsl(p.r, p.g, p.b);
	const pole = contrastRatio(0, destLum) >= contrastRatio(1, destLum) ? 0 : 1;
	if (pole === 0 && isNeutral(p)) return painted(p, LIGHT_PAGE_NEUTRAL_INK, LIGHT_PAGE_NEUTRAL_INK_RGB);
	if (pole === 1 && isNeutral(p) && relativeLuminance(p.r, p.g, p.b) < DARK_MAX_LUMINANCE) {
		return painted(p, LIGHT_INK, LIGHT_INK_RGB);
	}
	let fails = l;
	let passes = pole;
	for (let i = 0; i < 20; i++) {
		const mid = (fails + passes) / 2;
		const [mr, mg, mb] = hslToRgb(h, s, mid);
		if (
			contrastRatio(relativeLuminance(mr, mg, mb), destLum) >=
			EXPORT_MIN_CONTRAST + CONTRAST_MARGIN
		) {
			passes = mid;
		} else {
			fails = mid;
		}
	}
	const [r, g, b] = hslToRgb(h, s, passes);
	return painted(p, hexOf(r, g, b), [r, g, b]);
}

export function flattenAutoInkColor(color: string, page: string, tool: InkTool = "pen"): string {
	if (tool === "highlighter") return color;
	const p = parseColor(color);
	const d = parseColor(page);
	if (p === null || d === null || !isNeutral(p)) return color;
	const destLum = relativeLuminance(d.r, d.g, d.b);
	const darkPage = contrastRatio(0, destLum) < contrastRatio(1, destLum);
	if (darkPage && relativeLuminance(p.r, p.g, p.b) >= DARK_MAX_LUMINANCE) return color;
	return readableInkColor(color, page, tool);
}

export function isDarkTheme(doc: Document = document): boolean {
	return doc?.body?.classList?.contains("theme-dark") === true;
}

let adaptEnabled = true;
let darkOverride: boolean | null = null;

export function setInkThemeAdaptation(on: boolean): void {
	adaptEnabled = on;
}

export function inkThemeAdaptationEnabled(): boolean {
	return adaptEnabled;
}

export function refreshInkTheme(doc?: Document): void {
	void doc;
}

export function setInkThemeOverride(dark: boolean | null): void {
	darkOverride = dark;
}

export function inkThemeOverride(): boolean | null {
	return darkOverride;
}

export function inkColorFor(
	source: string | { readonly color: string; readonly tool?: InkTool }
): string {
	return canvasInk(source, false);
}

export function liveInkColorFor(
	source: string | { readonly color: string; readonly tool?: InkTool }
): string {
	return canvasInk(source, true);
}

export function setLiveInkAsSaved(on: boolean): void {
	liveAsSaved = on;
}

function canvasInk(
	source: string | { readonly color: string; readonly tool?: InkTool },
	live: boolean
): string {
	const color = typeof source === "string" ? source : source.color;
	if (destination !== null) {
		return exportInkColor(
			color,
			destination,
			typeof source === "string" ? "pen" : source.tool
		);
	}
	if (!screenReadable || rawDepth > 0) return color;
	if (live && livePageDark !== null) return screenInkColor(color, livePageDark);
	if (live && liveAsSaved) return color;
	if (typeof source !== "string" && source.tool === "highlighter") return color;
	return screenInkColor(color, pageDark ?? screenInkDark());
}

let pageDark: boolean | null = null;
let livePageDark: boolean | null = null;

export function setLiveInkPage(dark: boolean | null): void {
	livePageDark = dark;
}

export function withInkPage<T>(dark: boolean, painter: () => T): T {
	const prev = pageDark;
	pageDark = dark;
	try {
		return painter();
	} finally {
		pageDark = prev;
	}
}

export function isNeutralInkColor(css: string): boolean {
	const p = parseColor(css);
	return p !== null && isNeutral(p);
}

let screenReadable = false;
let rawDepth = 0;
let liveAsSaved = false;
const SCREEN_LIGHT_PAGE = "#ffffff";
const SCREEN_DARK_PAGE = "#1e1e1e";
const screenDarkCache = new Map<string, string>();
const screenLightCache = new Map<string, string>();

export function setInkReadableOnScreen(on: boolean): void {
	screenReadable = on;
}

export function inkReadableOnScreenEnabled(): boolean {
	return screenReadable;
}

export function screenInkDark(): boolean {
	if (darkOverride !== null) return darkOverride;
	return typeof document !== "undefined" && isDarkTheme(document);
}

function screenInkColor(color: string, dark: boolean): string {
	const cache = dark ? screenDarkCache : screenLightCache;
	const hit = cache.get(color);
	if (hit !== undefined) return hit;
	const p = parseColor(color);
	const out =
		p !== null && isNeutral(p)
			? readableInkColor(color, dark ? SCREEN_DARK_PAGE : SCREEN_LIGHT_PAGE, "pen")
			: color;
	if (cache.size < CACHE_CAP) cache.set(color, out);
	return out;
}

export function withRawInk<T>(painter: () => T): T {
	rawDepth++;
	try {
		return painter();
	} finally {
		rawDepth--;
	}
}

let exportReadable = true;

let destination: string | null = null;

export function setInkExportReadability(on: boolean): void {
	exportReadable = on;
}

export function inkExportReadabilityEnabled(): boolean {
	return exportReadable;
}

export function exportInkColor(
	color: string,
	dest: string | null | undefined,
	tool?: InkTool
): string {
	if (dest === null || dest === undefined || !exportReadable) return color;
	return readableInkColor(color, dest, tool ?? "pen");
}

export function withInkDestination<T>(dest: string | null, painter: () => T): T {
	const prev = destination;
	destination = dest;
	try {
		return painter();
	} finally {
		destination = prev;
	}
}

export function inkDestination(): string | null {
	return destination;
}

export function resetInkTheme(): void {
	darkCache.clear();
	lightCache.clear();
	adaptEnabled = true;
	darkOverride = null;
	exportReadable = true;
	destination = null;
	screenReadable = false;
	rawDepth = 0;
	liveAsSaved = false;
	pageDark = null;
	livePageDark = null;
	screenDarkCache.clear();
	screenLightCache.clear();
}

export function inkThemeCacheSize(): { dark: number; light: number } {
	return { dark: darkCache.size, light: lightCache.size };
}
