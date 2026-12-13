/**
 * An export to PDF of a note with ink on a table, where the same note with no ink has a page end inside the table's one
 * row: a long cell of ten lines and a short cell of one, the long cell first or second. Each stroke on the table prints on
 * its line. Harness from ExportPdfTallParagraphPageOne.test.ts (page script, PDF read); a table block in place of its
 * second paragraph.
 */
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
if (!HAVE_ASAR) console.log("TABLE-ROW SKIP: HW_OBSIDIAN_ASAR is unset or missing; every cell in this file is skipped");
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
const NL = String.fromCharCode(10);

function stroke(id, pts, anchor) {
	const width = 3;
	const points = pts.map(([x, y], j) => ({ x, y, pressure: 0.5, t: j * 9 }));
	const xs = points.map(p => p.x), ys = points.map(p => p.y), pad = 4 + width / 2;
	const s = { id, tool: "pen", color: "#ff00ff", width, createdAt: 0, points,
		bbox: { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad, width: Math.max(...xs) - Math.min(...xs) + 2 * pad, height: Math.max(...ys) - Math.min(...ys) + 2 * pad } };
	s.lineAnchor = { ...anchor, y: s.bbox.y };
	return s;
}
const seg = (x0, y0, x1, y1) => Array.from({ length: 9 }, (_, j) => [x0 + (x1 - x0) * j / 8, y0 + (y1 - y0) * j / 8]);
function rectOf(node) { const r = document.createRange(); r.selectNodeContents(node); return r.getBoundingClientRect(); }
function rectCount(node) { const r = document.createRange(); r.selectNodeContents(node); return r.getClientRects().length; }

let cur = null;
/** At the print-media call: how far each block and each table line moved from the screen call, px; the strips per block; the table block's inline break-inside. */
function printRead() {
	const tTop = cur.table.getBoundingClientRect().top;
	const moves = cur.els.map((el, i) => r2(el.offsetTop - cur.els[0].offsetTop - cur.tops0[i]));
	const rows = {}, rects = {};
	for (const [n, node] of cur.watch) { rows[n] = r2(rectOf(node).top - tTop - cur.watch0[n]); rects[n] = rectCount(node); }
	return { strips: cur.els.map(el => el.querySelectorAll("svg.handwriting-embed-ink-strip").length), moves, rows, rects, tableH: cur.table.offsetHeight, brk: cur.table.style.breakInside };
}
window.tbTable = async (o) => {
	teardownEmbedInk();
	document.body.replaceChildren();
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
	// The app's print(): the container, the file name, then each top-level element in a div of its own.
	const div = document.body.appendChild(document.createElement("div"));
	div.className = "print";
	const root = div.appendChild(document.createElement("div"));
	root.className = "markdown-preview-view markdown-rendered show-properties";
	root.appendChild(document.createElement("h1")).textContent = o.title;
	let fm = null;
	if (o.fmLines > 0) {
		fm = root.appendChild(document.createElement("div"));
		fm.className = "mod-frontmatter mod-ui";
		const pre = fm.appendChild(document.createElement("pre"));
		pre.className = "frontmatter language-yaml";
		pre.appendChild(document.createElement("code")).textContent = o.source.slice(1, o.fmLines - 1).join(NL);
		pre.style.display = "none";
	}
	// Each "Line n" text node, by n.
	const nodes = new Map();
	const put = (host, t) => {
		const node = host.appendChild(document.createTextNode(t));
		const m = /^Line ([0-9]+)$/.exec(t);
		if (m) nodes.set(Number(m[1]), node);
	};
	const lines = (host, list) => list.forEach((t, j) => { if (j) host.appendChild(document.createElement("br")); put(host, t); });
	// A paragraph as div > p, its lines split by br; the table as div > table, a head row and one body row of two cells.
	const blocks = o.blocks.map(b => {
		const el = root.appendChild(document.createElement("div"));
		if (b.kind === "table") {
			const table = el.appendChild(document.createElement("table"));
			const hr = table.appendChild(document.createElement("thead")).appendChild(document.createElement("tr"));
			for (const h of b.head) hr.appendChild(document.createElement("th")).textContent = h;
			const tr = table.appendChild(document.createElement("tbody")).appendChild(document.createElement("tr"));
			for (const cell of b.cells) lines(tr.appendChild(document.createElement("td")), cell);
		} else lines(el.appendChild(document.createElement("p")), o.source.slice(b.start, b.end + 1));
		return { el, kind: b.kind, start: b.start, end: b.end };
	});
	await frame();
	const first = blocks[0].el, p0 = first.firstElementChild.getBoundingClientRect().top;
	const lh = parseFloat(getComputedStyle(first.firstElementChild).lineHeight);
	const mid = (n) => { const rc = rectOf(nodes.get(n)); return (rc.top + rc.bottom) / 2 - p0; };
	// The top the plugin reads for source line i: a paragraph row's from its text, as the tall cells give it; a table has no rows
	// of its own (EmbedInkMeasure ROW_HOST), so lineTopIn shares its block's layout height evenly among its source lines.
	const lineTop = (i, n) => {
		const b = blocks.find(x => i >= x.start && i <= x.end);
		if (b.kind !== "table") return r2(mid(n) - lh / 2);
		return b.el.offsetTop - first.offsetTop + (i - b.start) * b.el.offsetHeight / (b.end - b.start + 1);
	};
	// Each stroke 36 px long, 56 px right of the one before, level on its line's middle.
	const strokes = o.marks.map((m, k) => {
		const x0 = 10 + 56 * k, y = r2(mid(m.n)), i = m.at;
		const a = { line: i + 1, top: lineTop(i, m.n), key: lineKey(o.source[i]), width: o.column, fontPx: o.fontPx,
			above: aboveOf(newAboveRun(), i + 1, j => lineKey(o.source[j - 1])) };
		const s = stroke("s" + k, seg(x0, y, x0 + 36, y), a);
		if (!m.anchor) delete s.lineAnchor;
		return s;
	});
	live = strokes;
	const text = o.source.join(NL);
	const own = [...(fm ? [[fm, 0, o.fmLines - 1]] : []), ...blocks.map(b => [b.el, b.start, b.end])];
	own.forEach(([el, s, e]) => attachEmbedInkOnceReady(el, root, o.path, provide, undefined, false, {
		section: () => ({ text, lineStart: s, lineEnd: e }), cached: () => null }));
	await frame(); await frame();
	// The table block's own inline break-inside before the export.
	cur = { root, print: null, brk0: blocks.find(b => b.kind === "table").el.style.breakInside };
	window.dispatchEvent(new Event("beforeprint"));
	await frame(); await frame();
	cur.els = blocks.map(b => b.el);
	cur.tops0 = cur.els.map(el => el.offsetTop - cur.els[0].offsetTop);
	cur.table = blocks.find(b => b.kind === "table").el;
	// At the screen call: each table line's top, px from the table block's top.
	const tTop = cur.table.getBoundingClientRect().top;
	cur.watch = [...nodes.entries()].filter(([n]) => n > o.lead && n <= o.lead + o.long + 1);
	cur.watch0 = {};
	for (const [n, node] of cur.watch) cur.watch0[n] = r2(rectOf(node).top - tTop);
	// At the screen call: each stroke's drawn box, px from the first block's top.
	const top0 = first.getBoundingClientRect().top;
	const drawn = [...root.querySelectorAll(":scope > svg.handwriting-embed-ink path")].map(p => { const r = p.getBoundingClientRect(); return { top: r2(r.top - top0), bottom: r2(r.bottom - top0) }; });
	const textH = [rectOf(nodes.get(5)).height, rectOf(nodes.get(o.lead + 1)).height].map(r2);
	// Made after the plugin's print listener: it reads inside the PDF print, after the plugin's print-media call.
	matchMedia("print").addEventListener("change", e => { if (e.matches && cur && !cur.print) cur.print = printRead(); });
	return { strokes: strokes.length, lh, drawn, textH, rows0: cur.watch0, tableH: cur.table.offsetHeight,
		anchors: strokes.map(s => s.lineAnchor ? r2(s.lineAnchor.top) : null), ys: strokes.map(s => r2(s.points[0].y)) };
};
window.tbEnd = async () => {
	window.dispatchEvent(new Event("afterprint"));
	await frame();
	const print = cur.print;
	// The table block's inline break-inside before the export and after its release.
	const brk = { before: cur.brk0, after: cur.table.style.breakInside };
	teardownEmbedInk();
	document.body.replaceChildren();
	cur = null;
	return { print, brk };
};
`;

const READER_JS = `
import * as pdfjs from "/pdf.min.mjs";
pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
function hue(r, g, b) {
	const mx = Math.max(r, g, b), mn = Math.min(r, g, b), c = mx - mn;
	if (c < 30) return -1;
	let h;
	if (mx === r) h = ((g - b) / c) % 6; else if (mx === g) h = (b - r) / c + 2; else h = (r - g) / c + 4;
	h *= 60; if (h < 0) h += 360;
	return h;
}
const near = (h, at) => { if (h < 0) return false; let d = Math.abs(h - at); if (d > 180) d = 360 - d; return d <= 28; };
const r2 = v => Math.round(v * 100) / 100;
/** The 8-connected blobs of mask of at least min pixels, px from the page's top left. */
function blobs(mask, cw, ch, R, p, min) {
	const n = cw * ch, seen = new Uint8Array(n), stack = new Int32Array(n), out = [];
	for (let i = 0; i < n; i++) {
		if (!mask[i] || seen[i]) continue;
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
				if (!seen[jj] && mask[jj]) { seen[jj] = 1; stack[sp++] = jj; }
			}
		}
		if (count >= min) out.push({ page: p, x0: r2(x0 / R), y0: r2(y0 / R), x1: r2((x1 + 1) / R), y1: r2((y1 + 1) / R),
			cx: r2((x0 + x1 + 1) / 2 / R), cy: r2((y0 + y1 + 1) / 2 / R), count });
	}
	return out;
}
window.readInk = async (url) => {
	const doc = await pdfjs.getDocument({ url }).promise;
	const out = { pages: doc.numPages, lines: {}, twice: [], inks: [], texts: [] };
	const R = 4;
	for (let p = 1; p <= doc.numPages; p++) {
		const page = await doc.getPage(p);
		const view = page.view;
		// Each "Line n": its page, its baseline and its left, px from the page's top left.
		const items = (await page.getTextContent()).items;
		out.texts.push(items.filter(t => (t.str ?? "").trim() !== "").length);
		for (const t of items) {
			const m = /^Line ([0-9]+)$/.exec((t.str ?? "").trim());
			if (!m) continue;
			const n = Number(m[1]);
			if (out.lines[n]) out.twice.push(n);
			out.lines[n] = { page: p, base: r2((view[3] - t.transform[5]) / 0.75), x: r2((t.transform[4] - view[0]) / 0.75) };
		}
		const W = (view[2] - view[0]) / 0.75, H = (view[3] - view[1]) / 0.75;
		const vp = page.getViewport({ scale: R / 0.75 });
		const cw = Math.ceil(W * R), ch = Math.ceil(H * R);
		const canvas = document.createElement("canvas"); canvas.width = cw; canvas.height = ch;
		const g = canvas.getContext("2d", { willReadFrequently: true });
		g.fillStyle = "#ffffff"; g.fillRect(0, 0, cw, ch);
		await page.render({ canvasContext: g, viewport: vp }).promise;
		const d = g.getImageData(0, 0, cw, ch).data;
		// Ink: magenta.
		const n = cw * ch, ink = new Uint8Array(n);
		for (let i = 0; i < n; i++) ink[i] = near(hue(d[4 * i], d[4 * i + 1], d[4 * i + 2]), 300) ? 1 : 0;
		out.inks.push(...blobs(ink, cw, ch, R, p, 8));
	}
	await doc.destroy();
	return out;
};
window.ready = true;
`;

// The app's dialog: Letter, portrait, margin code "2" (margins 0 in printToPdfDesktop's options), scale 1.
const SETTINGS = { includeName: true, pageSize: "Letter", landscape: false, margin: "2", downscalePercent: 100 };
const pdfOptions = { format: "Letter", landscape: false, margin: { top: "0", right: "0", bottom: "0", left: "0" }, printBackground: true, scale: 1 };
/** Half a point in the PDF read's px. */
const HALF_PT = 0.5 / 0.75;

interface Ink { page: number; x0: number; y0: number; x1: number; y1: number; cx: number; cy: number; count: number }
interface Row { page: number; base: number; x: number }
interface PdfRead { pages: number; lines: Record<number, Row>; twice: number[]; inks: Ink[]; texts: number[] }
interface Mounted { strokes: number; lh: number; drawn: Array<{ top: number; bottom: number }>; textH: number[]; rows0: Record<number, number>; tableH: number; anchors: Array<number | null>; ys: number[] }
interface PrintRead { strips: number[]; moves: number[]; rows: Record<number, number>; rects: Record<number, number>; tableH: number; brk: string }
interface Brk { before: string; after: string }
type W = Window & { tbTable(o: unknown): Promise<Mounted>; tbEnd(): Promise<{ print: PrintRead | null; brk: Brk }>; readInk(u: string): Promise<PdfRead> };

const FM = ["---", "handwriting-page-id: 6a670000-0000-4000-8000-0000000a0005", "---"];
/** The long cell's lines, the measured stroke's line in it (its 8th, a lower line), and the paragraph after the table. */
const LONG = 10, MEASURED = 8, TAIL = 3;
type Order = "long-first" | "short-first";
/**
 * "Line 1".."Line lead" as one paragraph, an empty line, then a table: a head row and one body row whose long cell holds
 * "Line lead+1".."Line lead+10" split by br and whose short cell holds "Line lead+11"; `order` puts the long cell first or
 * second in the row. Then an empty line and "Line lead+12".."Line lead+14". `ink`: five strokes, each level on its line:
 * Line 5 (the reference), the long cell's first line and its 8th line with the table row's line anchor, the same two with no anchor.
 */
interface TArm { name: string; lead: number; order: Order; ink: boolean }

function tableNote(a: TArm) {
	const run = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, k) => `Line ${from + k}`);
	const long = run(a.lead + 1, a.lead + LONG), short = [`Line ${a.lead + LONG + 1}`];
	const cells = a.order === "long-first" ? [long, short] : [short, long];
	const row = `| ${cells[0]!.join("<br>")} | ${cells[1]!.join("<br>")} |`;
	const tailFrom = a.lead + LONG + 2;
	const source = [...FM, ...run(1, a.lead), "", "| Notes | Done |", "| --- | --- |", row, "", ...run(tailFrom, tailFrom + TAIL - 1), ""];
	const f = FM.length, t = f + a.lead + 1, tl = t + 4;
	const blocks = [{ kind: "p", start: f, end: f + a.lead - 1 }, { kind: "table", start: t, end: t + 2, head: ["Notes", "Done"], cells }, { kind: "p", start: tl, end: tl + TAIL - 1 }];
	// The source line a "Line n" sits on: a paragraph's own line, or the table's body row.
	const at = (n: number) => (n <= a.lead ? f + n - 1 : n < tailFrom ? t + 2 : tl + n - tailFrom);
	const marks = a.ink ? [{ n: 5, anchor: true }, { n: a.lead + 1, anchor: true }, { n: a.lead + MEASURED, anchor: true }, { n: a.lead + 1, anchor: false }, { n: a.lead + MEASURED, anchor: false }] : [];
	return { path: `${a.name}.md`, title: a.name, source, fmLines: FM.length, blocks, lead: a.lead, long: LONG,
		marks: marks.map((m) => ({ ...m, at: at(m.n) })), column: 670, fontPx: 12, settings: SETTINGS };
}

let browser: Browser;
let reader: Page;
const pdfs = new Map<string, Bytes>();
let seq = 0;
const errors: string[] = [];
let appCss = "", stylesCss = "", pageJs = "";

/** A page at the paper's size with app.css, the plugin's styles and the page script; its errors kept under `name`. */
async function openPage(name: string): Promise<Page> {
	const p = await browser.newPage({ viewport: { width: 816, height: 1056 } });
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
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "exportPdfTableRowPageEnd.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) } });
	pageJs = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
	console.log("TABLE-ROW CHROMIUM", browser.version());
	// The rules of app.css and styles.css that can keep a table row whole: any break, orphans or widows rule, and any
	// print-media rule on a table element. A real export's print() may add rules of its own; those are not here.
	const css = await openPage("css");
	const rules = await css.evaluate(() => {
		const out: string[] = [];
		const walk = (list: CSSRuleList, media: string): void => {
			for (const r of Array.from(list)) {
				if (r instanceof CSSMediaRule) walk(r.cssRules, `${media}@media ${r.conditionText} `);
				else if (r instanceof CSSStyleRule) {
					const st = r.style.cssText;
					if (/break-|orphans|widows/.test(st) || (media.includes("print") && /(^|[^a-z-])(table|tr|td|th|thead|tbody)([^a-z-]|$)/.test(r.selectorText))) out.push(`${media}${r.selectorText} { ${st} }`);
				}
			}
		};
		for (const s of Array.from(document.styleSheets)) walk(s.cssRules, "");
		return out;
	});
	console.log("TABLE-ROW CSS", rules.length, JSON.stringify(rules.slice(0, 80)));
	await css.close();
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

interface Run { arm: TArm; mounted: Mounted; print: PrintRead | null; brk: Brk; r: PdfRead }
const runs = new Map<string, Run>();

/** The last "Line n" on each page. */
function lastOnPage(r: PdfRead): number[] {
	const out: number[] = [];
	for (const [n, row] of Object.entries(r.lines)) out[row.page - 1] = Math.max(out[row.page - 1] ?? 0, Number(n));
	return out;
}
/** Each line's page, "Line n" -> page. */
const pageOf = (r: PdfRead) => Object.fromEntries(Object.entries(r.lines).map(([n, row]) => [n, row.page]));
const rr = (v: number) => Math.round(v * 100) / 100;

/** One export on a fresh page, as the app makes it: the screen call, then the PDF print with the print-media call inside it. Once per arm. */
async function run(a: TArm): Promise<Run> {
	const had = runs.get(a.name);
	if (had) return had;
	const page = await openPage(a.name);
	try {
		const mounted = await page.evaluate((o) => (window as unknown as W).tbTable(o), tableNote(a));
		const pdf = await page.pdf(pdfOptions);
		const { print, brk } = await page.evaluate(() => (window as unknown as W).tbEnd());
		const out: Run = { arm: a, mounted, print, brk, r: await readPdf(a.name, pdf) };
		runs.set(a.name, out);
		console.log("TABLE-ROW READ", a.name, JSON.stringify({ arm: a, pages: out.r.pages, texts: out.r.texts, lastOnPage: lastOnPage(out.r), mounted, print, inks: out.r.inks }));
		console.log("TABLE-ROW ROWS", a.name, Object.entries(out.r.lines).map(([n, row]) => `${n}:${row.page}:${row.base}`).join(" "));
		return out;
	} finally {
		await page.close();
	}
}

function premises(u: Run, label: string): void {
	const a = u.arm, want = a.lead + LONG + 1 + TAIL;
	const missing = Array.from({ length: want }, (_, k) => k + 1).filter((n) => !u.r.lines[n]);
	expect({ strokes: u.mounted.strokes, errors, twice: u.r.twice, missing }, `premise ${label}: every stroke mounted, no page errors, every line read once`)
		.toEqual({ strokes: a.ink ? 5 : 0, errors: [], twice: [], missing: [] });
}

/** The blobs of stroke k: the ink whose span sits inside the stroke's 36 px, `dx` the page's offset of the ink's x. */
function blobsOf(r: PdfRead, k: number, dx: number): Ink[] {
	const x0 = 10 + 56 * k + dx;
	return r.inks.filter((b) => b.x0 >= x0 - 8 && b.x1 <= x0 + 36 + 8);
}
/** The ink's x offset on the page, read from the first stroke (level on Line 5): its blob's middle less the stroke's. */
function dxOf(r: PdfRead): number {
	const row = r.lines[5]!;
	const near = r.inks.filter((b) => b.page === row.page && Math.abs(b.cy - row.base) < 20).sort((p, q) => p.cx - q.cx);
	return near.length ? near[0]!.cx - 28 : NaN;
}

/** The calibration: the same table under a 70-line paragraph that crosses page 1's end, no ink. */
const CAL: TArm = { name: "tc", lead: 70, order: "long-first", ink: false };
/** The lead that puts the page end inside the table row: the long cell's 3rd line's baseline at or above page 1's last, its 4th about a row lower. */
async function leadFor(): Promise<number> {
	const c = await run(CAL), r = c.r;
	premises(c, "tc");
	const k = lastOnPage(r)[0]!, table = Array.from({ length: LONG + 1 + TAIL }, (_, j) => r.lines[71 + j]!.page);
	expect({ k: k > 10 && k < 70, lead: r.lines[70]!.page, table }, `premise tc: the paragraph crosses page 1's end, the table and the paragraph after it on page 2: ${JSON.stringify(lastOnPage(r))}`)
		.toEqual({ k: true, lead: 2, table: table.map(() => 2) });
	const kb = r.lines[k]!.base, b1 = r.lines[1]!.base, lh = (kb - b1) / (k - 1);
	const d = r.lines[71]!.base - r.lines[70]!.base, lhCell = (r.lines[70 + LONG]!.base - r.lines[71]!.base) / (LONG - 1);
	const lead = Math.floor((kb - 2 * lhCell - d - b1) / lh) + 1;
	console.log("TABLE-ROW CAL", JSON.stringify({ k, kb, b1, lh: rr(lh), lhCell: rr(lhCell), d: rr(d), lead, print: c.print }));
	expect(lead > 10 && lead < k, `premise tc: the lead ${lead} ends above page 1's end (Line ${k})`).toBe(true);
	return lead;
}

for (const order of ["short-first", "long-first"] as const) itA(`a table row a page end falls inside with no ink, ${order === "long-first" ? "the long cell first" : "the short cell first"}: ink on the long cell's lines prints on its lines`, async () => {
	const lead = await leadFor(), tag = order === "long-first" ? "l" : "s";
	const none = await run({ name: `${tag}0`, lead, order, ink: false });
	const u = await run({ name: `${tag}1`, lead, order, ink: true });
	premises(none, none.arm.name);
	premises(u, u.arm.name);
	const r = u.r, n1 = lead + 1, n8 = lead + MEASURED, nS = lead + LONG + 1;
	const longPages = Array.from({ length: LONG }, (_, j) => r.lines[n1 + j]!.page);
	const broke = new Set(longPages).size > 1;
	const dx = dxOf(r), ref = Number.isFinite(dx) ? blobsOf(r, 0, dx) : [];
	// Where a stroke drawn on its line's middle prints under that line's baseline, read on the Line 5 stroke.
	const c5 = ref.length === 1 ? ref[0]!.cy - r.lines[5]!.base : NaN;
	// Stroke k on "Line n": its blobs, and its middle's offset from where the Line 5 stroke puts a stroke on its line, px (+ lower, - higher).
	const read = (k: number, n: number) => {
		const b = Number.isFinite(dx) ? blobsOf(r, k, dx) : [], line = r.lines[n]!;
		return { k, n, line, blobs: b.map((x) => ({ page: x.page, y0: x.y0, y1: x.y1, cy: x.cy })), off: b.length === 1 && Number.isFinite(c5) ? rr(b[0]!.cy - line.base - c5) : null };
	};
	const strokes = { twinA: read(1, n1), measA: read(2, n8), twinN: read(3, n1), measN: read(4, n8) };
	// The stroke with no anchor on the 8th line against its twin with no anchor on the first, px.
	const offN = strokes.measN.off !== null && strokes.twinN.off !== null ? rr(strokes.measN.off - strokes.twinN.off) : null;
	console.log("TABLE-ROW ARM", JSON.stringify({ arm: u.arm.name, order, lead, broke, longPages, short: r.lines[nS]!.page, c5: rr(c5), dx, strokes, offN,
		print: u.print, nonePrint: none.print, brk: u.brk, noneBrk: none.brk, mounted: u.mounted, noneLongPages: Array.from({ length: LONG }, (_, j) => none.r.lines[n1 + j]!.page) }));
	// The table's lines may print on another page than with no ink: a table that carries ink may be held whole.
	const outside = (p: Record<string, number>) => Object.fromEntries(Object.entries(p).filter(([n]) => Number(n) < n1 || Number(n) > nS));
	expect({ lines: outside(pageOf(r)) }, `premise ${u.arm.name}: its lines outside the table print on the pages of the same note with no ink (${none.arm.name})`).toEqual({ lines: outside(pageOf(none.r)) });
	const noneLong = Array.from({ length: LONG }, (_, j) => none.r.lines[n1 + j]!.page);
	expect({ broke: new Set(noneLong).size > 1, first: none.r.lines[n1]!.page, measured: none.r.lines[n8]!.page, short: none.r.lines[nS]!.page },
		`premise ${none.arm.name}: with no ink the page end falls inside the table row, Line ${n1} and the short cell on page 1, Line ${n8} on page 2: the long cell's lines' pages ${JSON.stringify(noneLong)}`)
		.toEqual({ broke: true, first: 1, measured: 2, short: 1 });
	expect({ dx: Number.isFinite(dx), ref: ref.length, sameText: Math.abs(u.mounted.textH[0]! - u.mounted.textH[1]!) <= 0.5 },
		`premise ${u.arm.name}: the Line 5 stroke is read once; a cell's text is the paragraph's size: ${JSON.stringify(u.mounted.textH)}`).toEqual({ dx: true, ref: 1, sameText: true });
	const d = u.mounted.drawn, same = (p: number, q: number) => d[p] !== undefined && d[q] !== undefined && Math.abs(d[p]!.top - d[q]!.top) <= 0.5;
	expect.soft({ first: same(1, 3), measured: same(2, 4) }, `premise ${u.arm.name}: at the screen call each anchored stroke is drawn where its twin with no anchor is: ${JSON.stringify(d)}`)
		.toEqual({ first: true, measured: true });
	const on = (x: ReturnType<typeof read>) => (x.blobs.length === 1 && x.blobs[0]!.page === x.line.page && x.off !== null && Math.abs(x.off) <= HALF_PT ? true : x);
	expect.soft({ twinA: on(strokes.twinA), measA: on(strokes.measA), twinN: on(strokes.twinN), measN: on(strokes.measN), inks: r.inks.length },
		`${u.arm.name}: each stroke on the table prints once, on its line's page, on its line as the Line 5 stroke on its (no-anchor pair ${offN} px apart): ${JSON.stringify(r.inks)}`)
		.toEqual({ twinA: true, measA: true, twinN: true, measN: true, inks: 5 });
	// The table block is held whole at the print, and its own inline break-inside is back after the release.
	expect.soft({ atPrint: u.print?.brk ?? null, after: u.brk.after },
		`${u.arm.name}: the table block is held whole at the print and has its own break-inside back after it (before: ${JSON.stringify(u.brk.before)})`)
		.toEqual({ atPrint: "avoid", after: u.brk.before });
}, T);
