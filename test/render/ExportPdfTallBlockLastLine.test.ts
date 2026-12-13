/** An export to PDF: the stroke under a tall block's last line prints on a page. */
import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";

declare module "node:fs" { export function readFileSync(path: string): Uint8Array; }
declare const process: { env: Record<string, string | undefined> };
type Bytes = Awaited<ReturnType<Page["pdf"]>>;
const utf8 = (b: Uint8Array) => new TextDecoder("utf-8").decode(b);

const ASAR = process.env.HW_OBSIDIAN_ASAR ?? "";
const HAVE_ASAR = ASAR !== "" && existsSync(ASAR);
const OUT = process.env.HW_TB_OUT ?? "";
if (!HAVE_ASAR) console.log("EXPORT-PDF-TALL-BLOCK SKIP: HW_OBSIDIAN_ASAR is unset or missing; every cell in this file is skipped");
const itA = (HAVE_ASAR ? it : it.skip) as typeof it;
const T = 180_000;

function asarFile(asar: Uint8Array, path: string): Uint8Array {
	const dv = new DataView(asar.buffer, asar.byteOffset, asar.byteLength);
	const jsonLen = dv.getUint32(12, true);
	const header = JSON.parse(utf8(asar.subarray(16, 16 + jsonLen))) as { files: Record<string, unknown> };
	const base = 8 + dv.getUint32(4, true);
	let node = header as unknown as { files?: Record<string, unknown>; offset?: string; size?: number };
	for (const part of path.split("/")) node = node.files![part] as typeof node;
	const off = Number(node.offset);
	return asar.subarray(base + off, base + off + node.size!);
}

const PAGE = `
import { Platform } from "obsidian";
import { attachEmbedInkOnceReady, initEmbedInkColumnWidth, initEmbedInkRefresh, teardownEmbedInk } from "../../src/inline/EmbedInk";
import { initEmbedInkPrintCanvas, initEmbedInkPrintPaper } from "../../src/inline/EmbedInkPrint";
import { aboveOf, lineKey, newAboveRun } from "../../src/inline/LineAnchor";
import { installObsidianDom } from "./obsidianDom";

installObsidianDom();
const proto = HTMLElement.prototype;
proto.setCssStyles ??= function (s) { for (const k of Object.keys(s)) this.style[k] = s[k]; };
SVGElement.prototype.setCssStyles ??= proto.setCssStyles;
window.createDiv ??= () => document.createElement("div");
const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const r2 = v => Math.round(v * 100) / 100;

function stroke(id, pts, o) {
	const width = o.width ?? 3;
	const points = pts.map(([x, y], j) => ({ x, y, pressure: 0.5, t: j * 9 }));
	const xs = points.map(p => p.x), ys = points.map(p => p.y), pad = 4 + width / 2;
	const s = { id, tool: "pen", color: "#ff00ff", width, createdAt: 0, points,
		bbox: { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad, width: Math.max(...xs) - Math.min(...xs) + 2 * pad, height: Math.max(...ys) - Math.min(...ys) + 2 * pad } };
	if (o.anchor) s.lineAnchor = { ...o.anchor, y: s.bbox.y };
	return s;
}
const line = (id, x0, y0, x1, y1, o = {}) => stroke(id, Array.from({ length: 9 }, (_, j) => [x0 + (x1 - x0) * j / 8, y0 + (y1 - y0) * j / 8]), o);

let cur = null;
const log = [];
const box = el => el ? { top: r2(el.offsetTop), h: r2(el.offsetHeight), laid: !!el.offsetParent } : null;
// Every number the container's foot is made of, read without changing anything.
function readFoot(phase) {
	const { root, fm, para } = cur;
	const layer = root.querySelector(":scope > svg.handwriting-embed-ink");
	const end = root.querySelector(":scope > .handwriting-embed-ink-end");
	const cs = getComputedStyle(root);
	return { phase, media: matchMedia("print").matches, rootH: root.offsetHeight, minHeight: root.style.minHeight, padB: cs.paddingBottom,
		overflowY: cs.overflowY, fm: box(fm), para: box(para), paraMarginB: getComputedStyle(para.querySelector("p")).marginBottom,
		end: end ? { ...box(end), styleH: end.style.height } : null,
		layer: layer ? { top: layer.style.top, h: layer.getAttribute("height"), viewBox: layer.getAttribute("viewBox"), stripped: layer.classList.contains("is-stripped") } : null,
		strips: [...root.querySelectorAll("svg.handwriting-embed-ink-strip")].map(s => ({ top: s.style.top, h: s.getAttribute("height"), viewBox: s.getAttribute("viewBox"), paths: s.querySelectorAll("path").length })) };
}
// The container's end against the ink's foot (the lowest strip, else the layer), document px.
function endRead(phase) {
	const root = cur.root, sy = window.scrollY, rb = root.getBoundingClientRect().bottom + sy;
	const strips = [...root.querySelectorAll("svg.handwriting-embed-ink-strip")].map(s => s.getBoundingClientRect().bottom + sy);
	const layer = root.querySelector(":scope > svg.handwriting-embed-ink");
	const foot = strips.length ? Math.max(...strips) : layer ? layer.getBoundingClientRect().bottom + sy : NaN;
	const end = root.querySelector(":scope > .handwriting-embed-ink-end");
	const cs = getComputedStyle(root);
	return { phase, media: matchMedia("print").matches, rootBottom: r2(rb), foot: r2(foot), off: r2(rb - foot), strips: strips.length,
		padB: cs.paddingBottom, minHeight: root.style.minHeight, minHeightCs: cs.minHeight, rootTop: r2(root.getBoundingClientRect().top + sy),
		layerTop: layer ? layer.style.top : null, blockBottom: r2(cur.para.getBoundingClientRect().bottom + sy),
		end: end ? { top: r2(end.getBoundingClientRect().top + sy), h: end.style.height } : null };
}
window.tbDesk = async (o) => {
	teardownEmbedInk();
	document.body.replaceChildren();
	log.length = 0;
	if (o.theme) {
		// The app's bottom gap (the last block's margin) and padding, one pair per media.
		const rule = v => ".print > .markdown-preview-view { padding-bottom: " + v.pad + "px !important; } .print > .markdown-preview-view > div > p { margin-bottom: " + v.gap + "px !important; }";
		// In print: the container's min-height off, or held at printMin (arm TG).
		const noMin = ".print > .markdown-preview-view { min-height: " + (o.printMin ?? 0) + "px !important; }";
		// held: on screen the container is the window's height, as in the app, so its min-height sets its end.
		const held = o.theme.held ? " .print { height: 100%; }" : "";
		document.head.appendChild(document.createElement("style")).textContent = "@media screen { " + rule(o.theme.screen) + held + " } @media print { " + rule(o.theme.print) + " " + noMin + " }";
	}
	document.body.className = "theme-light";
	document.body.style.setProperty("--font-text-size", o.fontPx + "px");
	Platform.isMobileApp = false;
	Platform.isMobile = false;
	initEmbedInkColumnWidth(() => o.column);
	initEmbedInkPrintPaper(() => o.settings);
	initEmbedInkPrintCanvas(null);
	let live = [];
	const provide = () => live;
	initEmbedInkRefresh(() => live);
	addEventListener("beforeprint", () => log.push({ ev: "beforeprint", media: matchMedia("print").matches }));
	addEventListener("afterprint", () => log.push({ ev: "afterprint", media: matchMedia("print").matches }));
	matchMedia("print").addEventListener("change", e => log.push({ ev: "media", print: e.matches, strips: document.querySelectorAll("svg.handwriting-embed-ink-strip").length }));
	// Made before the plugin attaches, so it reads at the flip, before the plugin's print-media call.
	if (o.theme) matchMedia("print").addEventListener("change", e => { if (e.matches && cur && !cur.flip) cur.flip = endRead("flip"); });
	const div = document.body.appendChild(document.createElement("div"));
	div.className = "print";
	// The app's print(): the container, the file name, then each top-level element in a div of its own.
	const root = div.appendChild(document.createElement("div"));
	root.className = o.fm ? "markdown-preview-view markdown-rendered show-properties" : "markdown-preview-view markdown-rendered";
	root.appendChild(document.createElement("h1")).textContent = o.title;
	let fm = null;
	if (o.fm) {
		// The frontmatter renders as a pre.frontmatter; the app's post-processor hides it and marks its div mod-frontmatter mod-ui.
		fm = root.appendChild(document.createElement("div"));
		fm.className = "mod-frontmatter mod-ui";
		const pre = fm.appendChild(document.createElement("pre"));
		pre.className = "frontmatter language-yaml";
		pre.appendChild(document.createElement("code")).textContent = o.source.slice(1, o.fmLines - 1).join("\\n");
		pre.style.display = "none";
	}
	const para = root.appendChild(document.createElement("div"));
	const p = para.appendChild(document.createElement("p"));
	o.source.slice(o.paraStart, o.paraEnd + 1).forEach((t, j) => { if (j) p.appendChild(document.createElement("br")); p.append(t); });
	// o.tail: a short last block after the tall one, the ink under its last line.
	const last = o.tail ? root.appendChild(document.createElement("div")) : para;
	const lastP = o.tail ? last.appendChild(document.createElement("p")) : p;
	if (o.tail) o.source.slice(o.tail.start, o.tail.end + 1).forEach((t, j) => { if (j) lastP.appendChild(document.createElement("br")); lastP.append(t); });
	const lastEnd = o.tail ? o.tail.end : o.paraEnd;
	await frame();
	// Level strokes, 36 px long, 56 px apart, each on its line's middle; a line's top as the editor lays it out from the block's foot.
	const a = last.getBoundingClientRect(), p0 = p.getBoundingClientRect();
	const lh = parseFloat(getComputedStyle(lastP).lineHeight);
	const strokes = o.inkLines.map((n, k) => {
		const i = n - 1, up = i - lastEnd;
		const top = r2(a.bottom - p0.top + (up - 1) * lh), y = r2(top + lh / 2 + (o.dy ?? 0)), x0 = 10 + 56 * k;
		return line("s" + k, x0, y, x0 + 36, y, { anchor: { line: n, top, key: lineKey(o.source[i]), width: o.column, fontPx: o.fontPx,
			above: aboveOf(newAboveRun(), n, j => lineKey(o.source[j - 1])) } });
	});
	live = strokes;
	const text = o.source.join("\\n");
	if (o.cached) {
		// One post-process call on the whole container, no section info: the cached sections, laid onto the blocks.
		const sections = [...(o.fm ? [{ type: "yaml", lineStart: 0, lineEnd: o.fmLines - 1 }] : []), { type: "paragraph", lineStart: o.paraStart, lineEnd: o.paraEnd },
			...(o.tail ? [{ type: "paragraph", lineStart: o.tail.start, lineEnd: o.tail.end }] : [])];
		attachEmbedInkOnceReady(root, root, o.path, provide, undefined, false, { section: () => null, cached: () => ({ sections, text }) });
	} else {
		const own = [...(fm ? [[fm, 0, o.fmLines - 1]] : []), [para, o.paraStart, o.paraEnd], ...(o.tail ? [[last, o.tail.start, o.tail.end]] : [])];
		own.forEach(([el, s, e]) => attachEmbedInkOnceReady(el, root, o.path, provide, undefined, false, {
			section: () => ({ text, lineStart: s, lineEnd: e }), cached: () => null }));
	}
	await frame(); await frame();
	cur = { div, root, fm, para: last, screenH: root.offsetHeight, reads: [], ends: [] };
	cur.reads.push(readFoot("mounted"));
	window.dispatchEvent(new Event("beforeprint"));
	await frame(); await frame();
	cur.reads.push(readFoot("screen call"));
	if (o.theme) {
		cur.ends.push(endRead("screen call"));
		// Made after the plugin's print listener, so it reads after the plugin's print-media call, inside the PDF print.
		matchMedia("print").addEventListener("change", e => { if (e.matches && cur && cur.ends.length === 1) cur.ends.push(endRead("print call")); });
	}
	return { strokes: strokes.length, lh };
};
window.tbFrames = async () => { await frame(); await frame(); };
window.tbPrintRead = () => { const r = readFoot("print call"); cur.reads.push(r); return r; };
window.tbEnd = async () => {
	const events = [...log];
	window.dispatchEvent(new Event("afterprint"));
	await frame();
	const back = { screenH: cur.screenH, rootH: cur.root.offsetHeight, ends: cur.root.querySelectorAll(".handwriting-embed-ink-end").length,
		pStyle: cur.para.querySelector("p").getAttribute("style") };
	const reads = cur.reads, ends = cur.ends, flip = cur.flip ?? null;
	teardownEmbedInk();
	document.body.replaceChildren();
	cur = null;
	return { back, reads, events, ends, flip };
};
`;

const READER_JS = `
import * as pdfjs from "/pdf.min.mjs";
pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
function inkPx(r, g, b) {
	const mx = Math.max(r, g, b), mn = Math.min(r, g, b), c = mx - mn;
	if (c < 30) return false;
	let h;
	if (mx === r) h = ((g - b) / c) % 6; else if (mx === g) h = (b - r) / c + 2; else h = (r - g) / c + 4;
	h *= 60; if (h < 0) h += 360;
	let d = Math.abs(h - 300); if (d > 180) d = 360 - d;
	return d <= 28;
}
const r2 = v => Math.round(v * 100) / 100;
window.readInk = async (url) => {
	const doc = await pdfjs.getDocument({ url }).promise;
	const out = { pages: doc.numPages, inks: [], texts: [] };
	const R = 4;
	for (let p = 1; p <= doc.numPages; p++) {
		const page = await doc.getPage(p);
		// The page's text items that are not blank.
		out.texts.push((await page.getTextContent()).items.filter(t => (t.str ?? "").trim() !== "").length);
		const view = page.view;
		const W = (view[2] - view[0]) / 0.75, H = (view[3] - view[1]) / 0.75;
		const vp = page.getViewport({ scale: R / 0.75 });
		const cw = Math.ceil(W * R), ch = Math.ceil(H * R);
		const canvas = document.createElement("canvas"); canvas.width = cw; canvas.height = ch;
		const g = canvas.getContext("2d", { willReadFrequently: true });
		g.fillStyle = "#ffffff"; g.fillRect(0, 0, cw, ch);
		await page.render({ canvasContext: g, viewport: vp }).promise;
		const d = g.getImageData(0, 0, cw, ch).data;
		const n = cw * ch, ink = new Uint8Array(n), seen = new Uint8Array(n), stack = new Int32Array(n);
		for (let i = 0; i < n; i++) ink[i] = inkPx(d[4 * i], d[4 * i + 1], d[4 * i + 2]) ? 1 : 0;
		for (let i = 0; i < n; i++) {
			if (!ink[i] || seen[i]) continue;
			let sp = 0; stack[sp++] = i; seen[i] = 1;
			let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, count = 0;
			while (sp) {
				const j = stack[--sp], x = j % cw, y = (j - x) / cw;
				count++;
				if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const xx = x + dx, yy = y + dy;
					if ((!dx && !dy) || xx < 0 || yy < 0 || xx >= cw || yy >= ch) continue;
					const jj = yy * cw + xx;
					if (!seen[jj] && ink[jj]) { seen[jj] = 1; stack[sp++] = jj; }
				}
			}
			if (count >= 8) out.inks.push({ page: p, x0: r2(x0 / R), y0: r2(y0 / R), x1: r2((x1 + 1) / R), y1: r2((y1 + 1) / R),
				w: r2((x1 + 1 - x0) / R), h: r2((y1 + 1 - y0) / R), cx: r2((x0 + x1 + 1) / 2 / R), count });
		}
	}
	await doc.destroy();
	return out;
};
window.ready = true;
`;

// The app's dialog: Letter, portrait, margin code "2" (margins 0 in printToPdfDesktop's options), scale 1.
const SETTINGS = { includeName: true, pageSize: "Letter", landscape: false, margin: "2", downscalePercent: 100 };
const pdfOptions = { format: "Letter", landscape: false, margin: { top: "0", right: "0", bottom: "0", left: "0" }, printBackground: true, scale: 1 };

interface Ink { page: number; x0: number; y0: number; x1: number; y1: number; w: number; h: number; cx: number; count: number }
interface PdfRead { pages: number; inks: Ink[]; texts: number[] }
type W = Window & { tbDesk(o: unknown): Promise<any>; tbFrames(): Promise<void>; tbPrintRead(): any; tbEnd(): Promise<any>; readInk(u: string): Promise<PdfRead> };

const FM = ["---", "handwriting-page-id: 6a670000-0000-4000-8000-0000000a0065", "---"];
const igOf = (extra = 0) => [...Array.from({ length: 107 + extra }, (_, k) => `Above line ${String(k + 1).padStart(2, "0")} of ig108.`), "Paragraph above."];
interface Gap { gap: number; pad: number }
/** `past`: placed from that arm's print so the lowest stroke starts just past a page end (`extra` lines, strokes moved `dy` px in their lines). */
/** `heldFrom`: the print min-height held `heldLess` px under that arm's print-call min-height, its ink's foot (`printMin`). */
/** `tail`: lines in a short last block after the tall one. `near`: placed from that arm so the lowest stroke's foot prints `above` px over a page end. */
interface Arm { name: string; fm: boolean; cached: boolean; fontPx: number; scale?: number; inPdf?: boolean; theme?: Theme; past?: string; extra?: number; dy?: number; heldFrom?: string; heldLess?: number; printMin?: number; tail?: number; near?: string; above?: number }
/** `held`: on screen the container is the window's height, so its min-height sets its end and the padding sits inside it. */
interface Theme { screen: Gap; print: Gap; held?: boolean }
// The app's gap and padding under the last block, px, read in the app at the screen call and the print call.
const THEME_U = { screen: { gap: 22, pad: 8 }, print: { gap: 0, pad: 8 } };
const THEME_U16 = { screen: { gap: 28, pad: 8 }, print: { gap: 0, pad: 8 } };
// A last block whose margin prints, the container's screen height held as in the app.
const THEME_K: Theme = { screen: { gap: 22, pad: 8 }, print: { gap: 22, pad: 8 }, held: true };
const ARMS: Arm[] = [
	{ name: "A", fm: true, cached: true, fontPx: 12 },
	{ name: "A16", fm: true, cached: true, fontPx: 16 },
	{ name: "AD", fm: true, cached: true, fontPx: 12, scale: 1.8 },
	{ name: "AF", fm: true, cached: false, fontPx: 12 },
	{ name: "AC", fm: false, cached: true, fontPx: 12 },
	{ name: "U", fm: false, cached: false, fontPx: 12 },
	{ name: "AP", fm: true, cached: true, fontPx: 12, inPdf: true },
	{ name: "TU", fm: false, cached: false, fontPx: 12, inPdf: true, theme: THEME_U },
	{ name: "TU16", fm: false, cached: false, fontPx: 16, inPdf: true, theme: THEME_U16 },
	{ name: "TG", fm: false, cached: false, fontPx: 12, inPdf: true, theme: THEME_U, heldFrom: "TU", heldLess: 5 },
	// Recorded, not asserted: TU's values with the ink's foot just past a page end, where the page count may not reach it.
	{ name: "TP", fm: false, cached: false, fontPx: 12, inPdf: true, theme: THEME_U, past: "TU" },
	// A short last block with the ink under its last line, its margin printed; one line added so no stroke falls on a page end (a stroke there prints cut, as at the base).
	{ name: "TS", fm: false, cached: false, fontPx: 12, inPdf: true, theme: THEME_K, tail: 3, extra: 1 },
	// TS with the lowest stroke's foot 4 px above a page end; strokes 4 px up after placing: at TF's line count the paged block prints 4 px lower than TS's.
	{ name: "TF", fm: false, cached: false, fontPx: 12, inPdf: true, theme: THEME_K, tail: 3, near: "TS", above: 4, dy: -4 },
];

function armArgs(a: Arm) {
	const fmLines = a.fm ? FM.length : 0;
	const ig = igOf(a.extra);
	const tail = Array.from({ length: a.tail ?? 0 }, (_, k) => `Short line ${k + 1} of the last block.`);
	const source = [...(a.fm ? FM : []), ...ig, ...(tail.length ? ["", ...tail] : []), "", "", ""];
	// The three blank lines at the file's end: 1-based file lines.
	const last = fmLines + ig.length + (tail.length ? 1 + tail.length : 0);
	const tailAt = fmLines + ig.length + 1;
	return { path: "ig108.md", title: "ig108", source, fm: a.fm, fmLines, cached: a.cached, paraStart: fmLines, paraEnd: fmLines + ig.length - 1,
		tail: tail.length ? { start: tailAt, end: tailAt + tail.length - 1 } : null,
		inkLines: [last + 1, last + 2, last + 3], column: 670, fontPx: a.fontPx, settings: SETTINGS, theme: a.theme ?? null, dy: a.dy ?? 0, printMin: a.printMin ?? null };
}

/** Letter at 96 px an inch, margins 0, scale 1: one page's height in the PDF read's px. */
const PAGE_PX = 1056;
const r2 = (v: number) => Math.round(v * 100) / 100;
/** From arm `from`'s print: the lines to add and the px to move the strokes so the lowest stroke's top prints 2 px past a page end; null if none. */
function pastPageEnd(from: string): { extra: number; dy: number; step: number; third: number; want: number } | null {
	// A lost stroke is the lowest, so the two leftmost blobs are the first two strokes when they sit one stroke (56 px) apart.
	const [s0, s1] = [...(results.get(from)?.r.inks ?? [])].sort((p, q) => p.cx - q.cx);
	if (!s0 || !s1 || s0.page !== s1.page || Math.abs(s1.cx - s0.cx - 56) > 2) return null;
	const step = r2(s1.y0 - s0.y0), third = r2(s0.y0 + 2 * step);
	let want = PAGE_PX + 2 - third;
	if (want < -step / 2) want += PAGE_PX;
	const extra = Math.round(want / step);
	return { extra, dy: r2(want - extra * step), step, third, want: r2(want) };
}
/** From arm `from`'s print call: the lines to add and the px to move the strokes so the lowest stroke's foot prints `above` px over a page end, counted from `from`'s own lines and move; null if none. */
function footNearPageEnd(from: string, above: number): { extra: number; dy: number; step: number; foot: number; want: number } | null {
	const u = results.get(from), own = ARMS.find(x => x.name === from);
	const foot = u?.end.ends?.[1]?.foot as number | undefined, step = u?.mounted.lh as number | undefined;
	if (foot === undefined || !Number.isFinite(foot) || step === undefined || !(step > 0)) return null;
	let want = Math.ceil(foot / PAGE_PX) * PAGE_PX - above - foot;
	if (want < 0) want += PAGE_PX;
	const extra = Math.round(want / step);
	return { extra: extra + (own?.extra ?? 0), dy: r2(want - extra * step + (own?.dy ?? 0)), step, foot, want: r2(want) };
}

let browser: Browser;
let reader: Page;
const pdfs = new Map<string, Bytes>();
let seq = 0;
const errors: string[] = [];
const results = new Map<string, { mounted: any; during: any; r: PdfRead; end: any }>();
let appCss = "", stylesCss = "", pageJs = "";

/** A page at the paper's size with app.css, the plugin's styles and the page script; its errors kept under `name`. */
async function openPage(name: string, scale = 1): Promise<Page> {
	const p = await browser.newPage({ viewport: { width: 816, height: 1056 }, deviceScaleFactor: scale });
	p.on("pageerror", e => errors.push(`${name}: ${e.message}`));
	await p.setContent("<!doctype html><html><head></head><body></body></html>");
	await p.addStyleTag({ content: appCss });
	await p.addStyleTag({ content: stylesCss });
	await p.addScriptTag({ content: pageJs });
	return p;
}

beforeAll(async () => {
	if (!HAVE_ASAR) return;
	if (OUT) mkdirSync(OUT, { recursive: true });
	const asar = readFileSync(ASAR);
	appCss = utf8(asarFile(asar, "app.css"));
	stylesCss = readFileSync(fileURLToPath(new URL("../../styles.css", import.meta.url)), "utf8");
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "exportPdfTallBlockPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) } });
	pageJs = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
	const files: Record<string, { contentType: string; body: string | Bytes }> = {
		"/pdf.min.mjs": { contentType: "text/javascript", body: utf8(asarFile(asar, "lib/pdfjs/pdf.min.mjs")) },
		"/pdf.worker.min.mjs": { contentType: "text/javascript", body: utf8(asarFile(asar, "lib/pdfjs/pdf.worker.min.mjs")) },
		"/reader.html": { contentType: "text/html", body: `<!doctype html><html><body><script>window.activeWindow=window;window.activeDocument=document;</script><script type="module">${READER_JS}</script></body></html>` },
	};
	reader = await browser.newPage();
	reader.on("pageerror", e => errors.push(`reader: ${e.message}`));
	await reader.route("http://reader.test/**", (route) => {
		const path = new URL(route.request().url()).pathname;
		const pdf = pdfs.get(path);
		const f = files[path] ?? (pdf ? { contentType: "application/pdf", body: pdf } : undefined);
		return f ? route.fulfill({ status: 200, contentType: f.contentType, body: f.body }) : route.fulfill({ status: 404 });
	});
	await reader.goto("http://reader.test/reader.html");
	await reader.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true);
}, T);
afterAll(async () => { await browser?.close(); });

async function readPdf(name: string, pdf: Bytes): Promise<PdfRead> {
	const path = `/pdf/${++seq}.pdf`;
	pdfs.set(path, pdf);
	if (OUT) writeFileSync(`${OUT}/${seq}-${name}.pdf`, pdf);
	const r = await reader.evaluate((u) => (window as unknown as W).readInk(u), `http://reader.test${path}`);
	pdfs.delete(path);
	return r;
}

/** One export on a fresh page: the screen call, then the print-media call and the PDF in the rig's order, or (inPdf) the PDF straight from screen media. */
async function runArm(a: Arm) {
	const page = await openPage(a.name, a.scale ?? 1);
	try {
		const mounted = await page.evaluate((o) => (window as unknown as W).tbDesk(o), armArgs(a));
		let during: any = null;
		if (!a.inPdf) {
			await page.emulateMedia({ media: "print" });
			await page.evaluate(() => (window as unknown as W).tbFrames());
			during = await page.evaluate(() => (window as unknown as W).tbPrintRead());
		}
		const pdf = await page.pdf(pdfOptions);
		if (!a.inPdf) await page.emulateMedia({ media: "screen" });
		const end = await page.evaluate(() => (window as unknown as W).tbEnd());
		return { mounted, during, r: await readPdf(a.name, pdf), end };
	} finally {
		await page.close();
	}
}

for (const a of ARMS) {
	itA(`tall block arm ${a.name}`, async () => {
		const at = a.past ? pastPageEnd(a.past) : a.near ? footNearPageEnd(a.near, a.above ?? 4) : null;
		if ((a.past || a.near) && !at) {
			console.log("TB LIMIT", a.name, JSON.stringify({ void: a.past ? `arm ${a.past} printed no first two strokes on one page` : `arm ${a.near} has no print-call foot` }));
			return;
		}
		const printMin = a.heldFrom ? parseFloat(results.get(a.heldFrom)?.end.ends?.[1]?.minHeight ?? "") - (a.heldLess ?? 0) : undefined;
		expect(printMin === undefined || Number.isFinite(printMin), `premise ${a.name}: arm ${a.heldFrom}'s print-call min-height read`).toBe(true);
		const u = await runArm(at ? { ...a, extra: at.extra, dy: r2(at.dy + (a.dy ?? 0)) } : { ...a, printMin });
		results.set(a.name, u);
		console.log("TB ARM", a.name, JSON.stringify({ pages: u.r.pages, inks: u.r.inks.map(k => [k.page, k.cx, k.y0, k.w, k.h]), reads: u.end.reads, events: u.end.events, back: u.end.back }));
		if (a.theme) console.log("TB END", a.name, JSON.stringify(u.end.ends));
		if (at) console.log("TB LIMIT", a.name, JSON.stringify({ placed: at, pages: u.r.pages, printed: threePrint(a.name), ends: u.end.ends.map((e: { phase: string; rootBottom: number; foot: number; off: number }) => [e.phase, e.rootBottom, e.foot, e.off]) }));
		expect({ strokes: u.mounted.strokes, errors }, `premise ${a.name}: three strokes mounted, no page errors`).toEqual({ strokes: 3, errors: [] });
		if (!a.inPdf) expect({ media: u.during.media, layer: u.during.layer !== null }, `premise ${a.name}: print media and a layer at the print call`).toEqual({ media: true, layer: true });
	}, T);
}

/** The arm's printed blobs, left to right, and whether all three strokes are on a page, each the size of the others. */
function threePrint(name: string) {
	const inks = [...results.get(name)!.r.inks].sort((p, q) => p.cx - q.cx);
	const sized = inks.length === 3 && inks.every(k => Math.abs(k.w - inks[0]!.w) <= 1 && Math.abs(k.h - inks[0]!.h) <= 1);
	return { blobs: inks.length, sized, pages: inks.map(k => k.page), tops: inks.map(k => k.y0) };
}

function holds(name: string) {
	const got = threePrint(name);
	console.log("TB READ", name, JSON.stringify(got));
	expect({ blobs: got.blobs, sized: got.sized }, `${name}: the three strokes under the tall block's last line each print on a page: ${JSON.stringify(got)}`).toEqual({ blobs: 3, sized: true });
}

itA("the app's export shape: the stroke under a tall block's last line prints on a page", () => holds("A"), T);
itA("the app's export shape at font 16: the stroke under a tall block's last line prints on a page", () => holds("A16"), T);
itA("the app's export shape at a device scale of 1.8: the stroke under a tall block's last line prints on a page", () => holds("AD"), T);
itA("the frontmatter block with section info per block: the three strokes print", () => holds("AF"), T);
itA("cached sections with no frontmatter: the three strokes print", () => holds("AC"), T);
itA("control, row 19's shape: the three strokes print", () => holds("U"), T);

itA("the app's shape with the print-media call inside the PDF print: the three strokes print (void if no print-media change ran)", () => {
	const events = results.get("AP")!.end.events as Array<{ ev: string; print?: boolean }>;
	expect(events.some(e => e.ev === "media" && e.print === true), `premise AP: a print-media change ran during the PDF print: ${JSON.stringify(events)}`).toBe(true);
	holds("AP");
}, T);

/** A TU arm: the app's gap and padding held in each media, and at the print call the container ends at the ink's foot, 0 to 1 px below it. */
function endsAtFoot(name: string, theme: { screen: Gap; print: Gap }) {
	const [screen, print] = results.get(name)!.end.ends as Array<{ media: boolean; padB: string; off: number; strips: number }>;
	expect({ screen: screen && [screen.media, screen.padB], print: print && [print.media, print.padB, print.strips > 0] }, `premise ${name}: the app's padding in each media, strips at the print call: ${JSON.stringify([screen, print])}`)
		.toEqual({ screen: [false, `${theme.screen.pad}px`], print: [true, `${theme.print.pad}px`, true] });
	expect(print !== undefined && print.off >= 0 && print.off <= 1, `${name}: at the print call the container ends 0 to 1 px below the ink's foot: ${JSON.stringify(print)}`).toBe(true);
}

itA("the app's gap and padding, font 12: the three strokes print", () => holds("TU"), T);
itA("the app's gap and padding, font 16: the three strokes print", () => holds("TU16"), T);
itA("the app's gap and padding, font 12: the print container ends at the ink's foot", () => endsAtFoot("TU", THEME_U), T);
itA("the app's gap and padding, font 16: the print container ends at the ink's foot", () => endsAtFoot("TU16", THEME_U16), T);
itA("a print min-height 5 px above the ink's foot, font 12: the print container ends at the ink's foot", () => {
	const print = results.get("TG")?.end.ends[1], want = `${parseFloat(results.get("TU")?.end.ends[1]?.minHeight ?? "") - 5}px`;
	expect(print?.minHeightCs, `premise TG: the min-height held in print, 5 px under TU's: ${JSON.stringify(print)}`).toBe(want);
	endsAtFoot("TG", THEME_U);
}, T);

/** At the flip (before the plugin's print-media call): where the container ends against the ink's foot as the print call lays it out, and each page's text and ink. */
function flipOf(name: string) {
	const u = results.get(name);
	const flip = u?.end.flip as { media: boolean; strips: number; rootBottom: number } | null | undefined, foot = u?.end.ends?.[1]?.foot as number | undefined;
	const pages = u?.r.pages ?? 0;
	const empty = Array.from({ length: pages }, (_, k) => k + 1).filter(p => !(u!.r.texts[p - 1]! > 0) && !u!.r.inks.some(k => k.page === p));
	const f = { flipEnd: flip?.rootBottom, foot, off: flip && foot !== undefined ? r2(flip.rootBottom - foot) : null, media: flip?.media, strips: flip?.strips, pages, texts: u?.r.texts, empty };
	console.log("TB FLIP", name, JSON.stringify(f));
	return f;
}

/** The flip read is in print media before any strip, and there the container ends within 1 px of the ink's foot. */
function endsAtFlip(name: string) {
	const f = flipOf(name);
	expect({ media: f.media, strips: f.strips }, `premise ${name}: the flip read in print media, before the print call's strips: ${JSON.stringify(f)}`).toEqual({ media: true, strips: 0 });
	expect(f.off !== null && Math.abs(f.off) <= 1, `${name}: at the flip the container ends within 1 px of the lowest stroke's foot: ${JSON.stringify(f)}`).toBe(true);
}

itA("the app's gap and padding, the lowest stroke 2 px past a page end: the three strokes print", () => holds("TP"), T);
itA("the app's gap and padding, font 12: at the flip the container ends at the ink's foot", () => endsAtFlip("TU"), T);
itA("the app's gap and padding, font 16: at the flip the container ends at the ink's foot", () => endsAtFlip("TU16"), T);
itA("a print min-height 5 px above the ink's foot: at the flip the container ends at the ink's foot", () => endsAtFlip("TG"), T);
itA("the lowest stroke 2 px past a page end: at the flip the container ends at the ink's foot", () => endsAtFlip("TP"), T);
itA("a short last block whose margin prints: the three strokes print", () => holds("TS"), T);
itA("a short last block whose margin prints: the print container ends at the ink's foot", () => endsAtFoot("TS", THEME_K), T);
itA("a short last block whose margin prints: at the flip the container ends at the ink's foot", () => endsAtFlip("TS"), T);
itA("the lowest stroke's foot under 8 px above a page end: the strokes print, the container ends at the foot at the flip", () => {
	const foot = results.get("TF")?.end.ends?.[1]?.foot as number | undefined;
	const over = foot === undefined ? NaN : r2(Math.ceil(foot / PAGE_PX) * PAGE_PX - foot);
	expect(over > 0 && over < 8, `premise TF: the print call's ink foot ${foot} lies under 8 px above a page end (${over} px)`).toBe(true);
	holds("TF");
	endsAtFoot("TF", THEME_K);
	endsAtFlip("TF");
}, T);
itA("no export with the app's gap and padding has a page holding neither text nor ink", () => {
	const got = ["TU", "TU16", "TG", "TP", "TS", "TF"].map(n => [n, flipOf(n).empty]);
	expect(got, `a page with neither text nor ink: ${JSON.stringify(got)}`).toEqual(got.map(([n]) => [n, []]));
}, T);
itA("after the print each last paragraph has its own style back and no end block", () => {
	const got = ["TU", "TU16", "TG", "TP", "TS", "TF"].map(n => {
		const back = results.get(n)?.end.back;
		return [n, back ? back.pStyle : "unread", back?.ends];
	});
	expect(got, `the last paragraph's style attribute and the end blocks after the print: ${JSON.stringify(got)}`).toEqual(got.map(([n]) => [n, null, 0]));
}, T);
