/**
 * AN EXPORT TO PDF: INK DRAWN UNDER A NOTE'S LAST BLOCK PRINTS WHOLE (row 19, R19-1).
 *
 * Desktop flow (mount, beforeprint, print media, two frames, page.pdf Letter portrait at the 0.16 in margin, scale 1),
 * Obsidian 1.15.1's app.css from the asar, the plugin's styles.css, font 12 px, column 670. The note: a title and one
 * paragraph of 108 lines broken over pages, three level strokes on the three blank lines at
 * the file's end. Arms: U (app.css), U0 (the container's bottom padding 0), UM (the Minimal 9.0.2 theme), PAD (120 px);
 * the folded arms P, P0, PM (one text line under the ink); controls CZ, CZM (a one-page note); NI (ink inside the text).
 * UZ, PZ, U0Z, P0Z: U, P, U0, P0 at column 800 (a print zoom under 1); UX: U with beforeprint fired twice.
 * NI0: NI's note with no ink. UMA, PMA: UM, PM in the app's order, the print call inside the PDF print.
 * CV: CZ as a canvas note with its ink 100 px left of the text, so it prints as one page.
 * UPH: U through the phone or tablet export, on its own page: no print event, the div's zoom, the page string printed.
 * Env: HW_OBSIDIAN_ASAR (required; every cell skips without it), HW_R19_OUT (keeps the PDFs).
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
const OUT = process.env.HW_R19_OUT ?? "";
if (!HAVE_ASAR) console.log("EXPORT-PDF-END-INK SKIP: HW_OBSIDIAN_ASAR is unset or missing; every cell in this file is skipped");
const itA = (HAVE_ASAR ? it : it.skip) as typeof it;
const T = 180_000;
const MINIMAL_CSS = readFileSync(fileURLToPath(new URL("./fixtures/minimal-9.0.2-theme.css", import.meta.url)), "utf8");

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
// The phone or tablet export (printToPdfMobile): no print event; the div's zoom, two frames for the app's 200 ms, the page string.
async function phoneExport(div, root, strokes, scale) {
	div.style.zoom = String(scale);
	await frame(); await frame();
	const read = { ends: root.querySelectorAll(".handwriting-embed-ink-end").length, strips: div.querySelectorAll("svg.handwriting-embed-ink-strip").length, rootH: root.offsetHeight, zoom: div.style.zoom };
	const s = document.documentElement.cloneNode(false);
	const head = document.head.cloneNode(true);
	head.querySelectorAll("script").forEach(h => h.remove());
	const body = document.body.cloneNode(false);
	body.classList.remove("theme-dark");
	body.classList.add("theme-light");
	body.appendChild(div.cloneNode(true));
	s.append(head, body);
	const html = "<!doctype html>" + s.outerHTML;
	teardownEmbedInk();
	document.body.replaceChildren();
	return { strokes, phone: { ...read, html } };
}
window.r19Desk = async (o) => {
	teardownEmbedInk();
	document.body.replaceChildren();
	document.body.className = o.phone ? "is-mobile is-tablet theme-dark" : "theme-light";
	const th = document.getElementById("r19-theme");
	if (th) th.media = o.theme ? "all" : "not all";
	document.body.style.setProperty("--font-text-size", o.fontPx + "px");
	Platform.isMobileApp = !!o.phone;
	Platform.isMobile = !!o.phone;
	initEmbedInkColumnWidth(() => o.column);
	initEmbedInkPrintPaper(() => o.settings);
	initEmbedInkPrintCanvas(o.canvas ? () => true : null);
	let live = [];
	const provide = () => live;
	initEmbedInkRefresh(() => live);
	const div = document.body.appendChild(document.createElement("div"));
	div.className = o.phone ? "print theme-light" : "print";
	if (o.phone) div.setAttribute("aria-hidden", "true");
	const root = div.appendChild(document.createElement("div"));
	root.className = "markdown-preview-view markdown-rendered";
	root.appendChild(document.createElement("h1")).textContent = o.title;
	const sections = o.sections.map(sec => {
		const d = root.appendChild(document.createElement("div"));
		const p = d.appendChild(document.createElement("p"));
		o.source.slice(sec.start, sec.end + 1).forEach((t, j) => { if (j) p.appendChild(document.createElement("br")); p.append(t); });
		return d;
	});
	if (o.padBottom) root.style.paddingBottom = o.padBottom;
	await frame();
	let screenH = 0;
	// Level strokes, 36 px long, 56 px apart, each on its line's middle; a line's top as the editor lays it out from the ink block's foot.
	const p0 = root.querySelector("p").getBoundingClientRect();
	const a = sections[o.inkBlock].getBoundingClientRect();
	const lh = parseFloat(getComputedStyle(sections[o.inkBlock].querySelector("p")).lineHeight);
	const aEnd = o.sections[o.inkBlock].end;
	const strokes = o.inkLines.map((n, k) => {
		const i = n - 1, up = i - aEnd;
		const top = r2(a.bottom - p0.top + (up - 1) * lh), y = r2(top + lh / 2), x0 = 10 + 56 * k + o.dx;
		return line("s" + k, x0, y, x0 + 36, y, { anchor: { line: n, top, key: lineKey(o.source[i]), width: o.column, fontPx: o.fontPx,
			above: aboveOf(newAboveRun(), n, j => lineKey(o.source[j - 1])) } });
	});
	live = strokes;
	const text = o.source.join("\\n");
	sections.forEach((el, i) => attachEmbedInkOnceReady(el, root, o.path, provide, undefined, false, {
		section: () => ({ text, lineStart: o.sections[i].start, lineEnd: o.sections[i].end }), cached: () => null }));
	await frame(); await frame();
	screenH = root.offsetHeight;
	if (o.phone) return phoneExport(div, root, strokes.length, o.settings.downscalePercent / 100);
	window.dispatchEvent(new Event("beforeprint"));
	await frame(); await frame();
	// An export started again before the print: a second screen call.
	if (o.twice) {
		window.dispatchEvent(new Event("beforeprint"));
		await frame(); await frame();
	}
	cur = { div, root, sections, screenH };
	return { strokes: strokes.length, theme: th ? th.media : "none" };
};
window.r19Frames = async () => { await frame(); await frame(); };
window.r19PrintRead = () => {
	const { root } = cur;
	return { media: matchMedia("print").matches, layer: !!root.querySelector("svg.handwriting-embed-ink"),
		paddingBottom: getComputedStyle(root).paddingBottom, rootH: root.offsetHeight, minHeight: root.style.minHeight,
		zoom: root.style.zoom, ends: root.querySelectorAll(".handwriting-embed-ink-end").length };
};
window.r19End = async () => {
	window.dispatchEvent(new Event("afterprint"));
	await frame();
	// The screen after the export: the container's height before beforeprint, and no end block left.
	const back = { screenH: cur.screenH, rootH: cur.root.offsetHeight, ends: cur.root.querySelectorAll(".handwriting-embed-ink-end").length };
	teardownEmbedInk();
	document.body.replaceChildren();
	const th = document.getElementById("r19-theme");
	if (th) th.media = "not all";
	cur = null;
	return back;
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

// The rig vault's paper: Letter portrait, margin code "2" (0.16 in); the viewport is the paper's content box.
const SETTINGS = { includeName: true, pageSize: "Letter", landscape: false, margin: "2", downscalePercent: 100 };
const pdfOptions = { format: "Letter", landscape: false, margin: { top: "0.16in", right: "0.16in", bottom: "0.16in", left: "0.16in" }, printBackground: true, scale: 1 };

interface Ink { page: number; x0: number; y0: number; x1: number; y1: number; w: number; h: number; cx: number; count: number }
interface PdfRead { pages: number; inks: Ink[]; texts: number[] }

/** Each named arm's pages that hold neither text nor ink. */
function emptyPages(names: string[]): Array<[string, number[]]> {
	return names.map(n => {
		const r = results.get(n)!.r;
		return [n, Array.from({ length: r.pages }, (_, k) => k + 1).filter(p => !(r.texts[p - 1]! > 0) && !r.inks.some(k => k.page === p))];
	});
}
type W = Window & { r19Desk(o: unknown): Promise<any>; r19Frames(): Promise<void>; r19PrintRead(): any; r19End(): Promise<any>; readInk(u: string): Promise<PdfRead> };

const IG = [...Array.from({ length: 107 }, (_, k) => `Above line ${String(k + 1).padStart(2, "0")} of ig108.`), "Paragraph above."];
/** `inPdf`: no print-media call before the PDF; the print call runs inside the PDF print, in the app's order. */
interface Arm { name: string; title: string; source: string[]; sections: Array<{ start: number; end: number }>; inkBlock: number; inkLines: number[]; padBottom?: string; theme?: boolean; column?: number; twice?: boolean; canvas?: boolean; dx?: number; inPdf?: boolean }
const U: Arm = { name: "U", title: "ig108", source: [...IG, "", "", ""], sections: [{ start: 0, end: 107 }], inkBlock: 0, inkLines: [109, 110, 111] };
const P: Arm = { name: "P", title: "ig108", source: [...IG, "", "", "", "Below the ink."], sections: [{ start: 0, end: 107 }, { start: 111, end: 111 }], inkBlock: 0, inkLines: [109, 110, 111] };
const CZ: Arm = { name: "CZ", title: "cz", source: ["Filler 01 of cz.", "", "Filler 02 of cz.", "", "Paragraph above.", "", "", ""], sections: [{ start: 0, end: 0 }, { start: 2, end: 2 }, { start: 4, end: 4 }], inkBlock: 2, inkLines: [6, 7, 8] };
const ARMS: Arm[] = [
	U, P, CZ,
	{ ...U, name: "PAD", padBottom: "120px" },
	{ ...U, name: "U0", padBottom: "0px" },
	{ ...P, name: "P0", padBottom: "0px" },
	{ ...CZ, name: "CZM", theme: true },
	{ ...U, name: "UM", theme: true },
	{ ...P, name: "PM", theme: true },
	{ ...U, name: "NI", inkLines: [100, 101, 102] },
	{ ...U, name: "UZ", column: 800 },
	{ ...P, name: "PZ", column: 800 },
	{ ...U, name: "U0Z", padBottom: "0px", column: 800 },
	{ ...P, name: "P0Z", padBottom: "0px", column: 800 },
	{ ...U, name: "UX", twice: true },
	{ ...CZ, name: "CV", canvas: true, dx: -100 },
];
// Outside ARMS: NI's note with no ink; UM and PM printed in the app's order.
const MORE: Arm[] = [
	{ ...U, name: "NI0", inkLines: [] },
	{ ...U, name: "UMA", theme: true, inPdf: true },
	{ ...P, name: "PMA", theme: true, inPdf: true },
];

let browser: Browser;
let page: Page;
let reader: Page;
const pdfs = new Map<string, Bytes>();
let seq = 0;
const errors: string[] = [];
const results = new Map<string, { mounted: any; during: any; r: PdfRead; after: any }>();
let appCss = "", stylesCss = "", pageJs = "";

/** A page with app.css, the plugin's styles, the theme (off) and the page script; its errors kept under `name`. */
async function openPage(name: string): Promise<Page> {
	const p = await browser.newPage({ viewport: { width: 785, height: 1025 } });
	p.on("pageerror", e => errors.push(`${name}: ${e.message}`));
	await p.setContent("<!doctype html><html><head></head><body></body></html>");
	await p.addStyleTag({ content: appCss });
	await p.addStyleTag({ content: stylesCss });
	// The theme after the plugin's styles, as Obsidian orders a theme; off until an arm asks for it.
	const tag = await p.addStyleTag({ content: MINIMAL_CSS });
	await tag.evaluate((el) => { const s = el as HTMLStyleElement; s.id = "r19-theme"; s.media = "not all"; });
	await p.addScriptTag({ content: pageJs });
	return p;
}

beforeAll(async () => {
	if (!HAVE_ASAR) return;
	if (OUT) mkdirSync(OUT, { recursive: true });
	const asar = readFileSync(ASAR);
	appCss = utf8(asarFile(asar, "app.css"));
	stylesCss = readFileSync(fileURLToPath(new URL("../../styles.css", import.meta.url)), "utf8");
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "exportPdfEndInkPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) } });
	pageJs = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
	page = await openPage("page");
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

const armArgs = (a: Arm, phone = false) => ({ path: `${a.title}.md`, title: a.title, source: a.source, sections: a.sections, inkBlock: a.inkBlock, inkLines: a.inkLines, padBottom: a.padBottom, theme: !!a.theme, column: a.column ?? 670, twice: !!a.twice, canvas: !!a.canvas, dx: a.dx ?? 0, phone, fontPx: 12, settings: SETTINGS });

/** A printed PDF's ink, read on the reader page. */
async function readPdf(name: string, pdf: Bytes): Promise<PdfRead> {
	const path = `/pdf/${++seq}.pdf`;
	pdfs.set(path, pdf);
	if (OUT) writeFileSync(`${OUT}/${seq}-${name}.pdf`, pdf);
	const r = await reader.evaluate((u) => (window as unknown as W).readInk(u), `http://reader.test${path}`);
	pdfs.delete(path);
	return r;
}

/** The phone or tablet export on a fresh page (its triggers arm at a window's first attach); its string printed with scripts off. */
async function runPhone(a: Arm) {
	const p = await openPage("phone");
	try {
		const m = await p.evaluate((o) => (window as unknown as W).r19Desk(o), armArgs(a, true));
		const ctx = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 785, height: 1025 } });
		const pdf = await (async () => {
			const shown = await ctx.newPage();
			await shown.setContent(m.phone.html);
			await shown.emulateMedia({ media: "print" });
			return shown.pdf(pdfOptions);
		})().finally(() => ctx.close());
		return { m, r: await readPdf(a.name, pdf) };
	} finally {
		await p.close();
	}
}

/** One export on the shared page; an `inPdf` arm on a fresh page with no media set, so the PDF print sets print media. */
async function runArm(a: Arm) {
	const p = a.inPdf ? await openPage(a.name) : page;
	try {
		const mounted = await p.evaluate((o) => (window as unknown as W).r19Desk(o), armArgs(a));
		let during: any = null;
		if (!a.inPdf) {
			await p.emulateMedia({ media: "print" });
			await p.evaluate(() => (window as unknown as W).r19Frames());
			during = await p.evaluate(() => (window as unknown as W).r19PrintRead());
		}
		const pdf = await p.pdf(pdfOptions);
		if (!a.inPdf) await p.emulateMedia({ media: "screen" });
		const after = await p.evaluate(() => (window as unknown as W).r19End());
		return { mounted, during, r: await readPdf(a.name, pdf), after };
	} finally {
		if (a.inPdf) await p.close();
	}
}

for (const a of ARMS) {
	itA(`row19 arm ${a.name}`, async () => {
		const u = await runArm(a);
		results.set(a.name, u);
		console.log("ROW19 ARM", a.name, JSON.stringify({ pages: u.r.pages, inks: u.r.inks.map(k => [k.page, k.cx, k.y0, k.w, k.h]), during: u.during, after: u.after }));
		expect({ strokes: u.mounted.strokes, media: u.during.media, layer: u.during.layer, theme: u.mounted.theme === "all", zoomed: parseFloat(u.during.zoom) < 1 },
			`premise ${a.name}: three strokes, print media, a layer, the theme ${a.theme ? "on" : "off"}, ${a.column || a.canvas ? "a" : "no"} zoom under 1`)
			.toEqual({ strokes: 3, media: true, layer: true, theme: !!a.theme, zoomed: a.column !== undefined || !!a.canvas });
		expect(errors, `page errors ${a.name}`).toEqual([]);
	}, T);
}

for (const a of MORE) {
	itA(`row19 arm ${a.name}`, async () => {
		const u = await runArm(a);
		results.set(a.name, u);
		console.log("ROW19 ARM", a.name, JSON.stringify({ pages: u.r.pages, texts: u.r.texts, inks: u.r.inks.map(k => [k.page, k.cx, k.y0, k.w, k.h]), during: u.during, after: u.after }));
		expect({ strokes: u.mounted.strokes, theme: u.mounted.theme === "all", media: a.inPdf ? null : u.during.media },
			`premise ${a.name}: ${a.inkLines.length} strokes, the theme ${a.theme ? "on" : "off"}, ${a.inPdf ? "the print call inside the PDF print" : "print media"}`)
			.toEqual({ strokes: a.inkLines.length, theme: !!a.theme, media: a.inPdf ? null : true });
		expect(errors, `page errors ${a.name}`).toEqual([]);
	}, T);
}

/** Each stroke matched to its control's printed blob by x: the blobs there, the one blob's page and top, and whether its size is the control's within 1. */
function rows(name: string, control: string) {
	const ref = [...results.get(control)!.r.inks].sort((p, q) => p.cx - q.cx);
	const inks = results.get(name)!.r.inks;
	return ref.map((c, k) => {
		const m = inks.filter(b => Math.abs(b.cx - c.cx) <= 14 || (b.x0 < c.x1 && b.x1 > c.x0));
		const one = m.length === 1 ? m[0]! : null;
		return { stroke: k, blobs: m.length, page: one?.page ?? null, y0: one?.y0 ?? null, size: !!one && Math.abs(one.w - c.w) <= 1 && Math.abs(one.h - c.h) <= 1 };
	});
}

/** Three whole strokes in `name`, no strays, each on the page of the folded arm's stroke and within 2 css of its top. */
function holdsAsFolded(name: string, folded: string, control: string) {
	const got = rows(name, control), want = rows(folded, control);
	const strays = results.get(name)!.r.inks.length - got.filter(g => g.blobs === 1).length;
	const read = got.map((g, k) => ({ stroke: k, blobs: g.blobs, size: g.size, page: g.page, near: g.y0 !== null && want[k]!.y0 !== null && Math.abs(g.y0 - want[k]!.y0!) <= 2 }));
	console.log("ROW19 READ", name, "against", folded, JSON.stringify({ got, want, strays }));
	expect({ read, strays }, `${name} against ${folded}: ${JSON.stringify({ got, want })}`)
		.toEqual({ read: want.map((w, k) => ({ stroke: k, blobs: 1, size: true, page: w.page, near: true })), strays: 0 });
}

/** Three whole strokes in `name`, no strays, in line order down the pages; premise: a page end falls inside the ink under the last block. */
function wholeInOrder(name: string, control: string) {
	const got = rows(name, control);
	const strays = results.get(name)!.r.inks.length - got.filter(g => g.blobs === 1).length;
	const order = got.every((g, k) => !k || (g.page !== null && got[k - 1]!.page !== null && (g.page > got[k - 1]!.page! || (g.page === got[k - 1]!.page && g.y0! > got[k - 1]!.y0!))));
	console.log("ROW19 ORDER", name, JSON.stringify({ got, strays, order }));
	expect(new Set(got.map(g => g.page)).size, `premise ${name}: a page end falls inside the ink under the last block: ${JSON.stringify(got)}`).toBeGreaterThan(1);
	expect({ got: got.map(g => ({ stroke: g.stroke, blobs: g.blobs, size: g.size })), strays, order }, `${name} whole, in order: ${JSON.stringify(got)}`)
		.toEqual({ got: got.map((_, k) => ({ stroke: k, blobs: 1, size: true })), strays: 0, order: true });
}

/** Three whole strokes and no strays. */
function whole(name: string, control: string) {
	const got = rows(name, control);
	expect({ got: got.map(g => ({ stroke: g.stroke, blobs: g.blobs, size: g.size })), inks: results.get(name)!.r.inks.length }, `${name} whole: ${JSON.stringify(got)}`)
		.toEqual({ got: got.map((_, k) => ({ stroke: k, blobs: 1, size: true })), inks: 3 });
}

// Printed in the app's order: the print call inside the PDF print.
itA("R19-1: under the Minimal theme, ink under the last block prints whole, where the folded arm prints it", () => {
	expect(rows("CZM", "CZM").length, "premise: the Minimal control prints three blobs").toBe(3);
	holdsAsFolded("UMA", "PMA", "CZM");
}, T);

itA("R19-1 second arm: with no bottom padding, a page end inside the ink under the last block: each stroke prints once, whole, in order", () => {
	wholeInOrder("U0", "CZ");
}, T);

itA("control: at app.css's padding, a page end inside the ink under the last block: each stroke prints once, whole, in order", () => {
	expect(rows("CZ", "CZ").length, "premise: the control prints three blobs").toBe(3);
	wholeInOrder("U", "CZ");
}, T);

itA("controls: the folded arms, the padded arm and both one-page notes print whole", () => {
	for (const [name, control] of [["P", "CZ"], ["P0", "CZ"], ["PM", "CZM"], ["PAD", "CZ"], ["CZ", "CZ"], ["CZM", "CZM"]] as const) whole(name, control);
}, T);

itA("ink inside the text prints whole", () => {
	whole("NI", "CZ");
}, T);

// Page counts from the fix that starts a paragraph with ink on page 1: each is the base's or one fewer, never more.
itA("a note with no ink under its last block prints the page count it printed at the base, or one fewer, and no page with neither text nor ink", () => {
	const names = ["P", "P0", "PM", "CZ", "CZM"];
	const pages = Object.fromEntries([...names, "NI"].map(n => [n, results.get(n)!.r.pages]));
	expect(pages).toEqual({ P: 3, P0: 3, PM: 3, CZ: 1, CZM: 1, NI: 3 });
	expect(emptyPages(names), "a page with neither text nor ink").toEqual(names.map(n => [n, []]));
}, T);

itA("ink inside the text prints the pages of the same note with no ink, each page's text the same", () => {
	const ni = results.get("NI")!, twin = results.get("NI0")!;
	console.log("ROW19 TWIN", JSON.stringify({ NI: { pages: ni.r.pages, texts: ni.r.texts, rootH: ni.during.rootH, minHeight: ni.during.minHeight }, NI0: { pages: twin.r.pages, texts: twin.r.texts, rootH: twin.during.rootH, minHeight: twin.during.minHeight } }));
	expect({ pages: ni.r.pages, texts: ni.r.texts }).toEqual({ pages: twin.r.pages, texts: twin.r.texts });
}, T);

itA("ink under the last block prints on as many pages as the base printed, or one fewer: no page added, and no page with neither text nor ink", () => {
	const names = ["U", "PAD", "U0", "UM", "UZ", "U0Z", "UX"];
	const pages = Object.fromEntries(names.map(n => [n, results.get(n)!.r.pages]));
	expect(pages).toEqual({ U: 3, PAD: 3, U0: 3, UM: 2, UZ: 2, U0Z: 2, UX: 3 });
	expect(emptyPages(names), "a page with neither text nor ink").toEqual(names.map(n => [n, []]));
}, T);

// The padded arm is the reference here: at this base the folded twins print their ink lower under a zoom (PZ 13 css under UZ).
itA("under a print zoom under 1, ink under the last block with no bottom padding prints whole, where the padded arm prints it", () => {
	for (const name of ["UZ", "PZ", "P0Z"]) whole(name, name);
	holdsAsFolded("U0Z", "UZ", "UZ");
}, T);

itA("an export started twice before the print, a page end inside the ink under the last block: each stroke prints once, whole, in order", () => {
	wholeInOrder("UX", "CZ");
	const ends = Object.fromEntries(ARMS.map(a => [a.name, results.get(a.name)!.during.ends]));
	expect(Object.values(ends).every(n => n <= 1), `at most one end block during the print: ${JSON.stringify(ends)}`).toBe(true);
}, T);

// Each container's height during the print as read at the base, which has no end block.
const BASE_PRINT_H = { U: 2066, P: 2135, CZ: 208, PAD: 2151, U0: 2066, P0: 2087, CZM: 213, UM: 2047, PM: 2104, NI: 2063, UZ: 2066, PZ: 2135, U0Z: 2066, P0Z: 2087, UX: 2066, CV: 208 };

itA("during the print the end block adds no height: each container is as tall as at the base", () => {
	expect(Object.fromEntries(ARMS.map(a => [a.name, results.get(a.name)!.during.rootH]))).toEqual(BASE_PRINT_H);
}, T);

itA("a canvas note printed as one page takes no end block: its height and page count as at the base", () => {
	const cv = results.get("CV")!;
	expect({ ends: cv.during.ends, rootH: cv.during.rootH, pages: cv.r.pages }).toEqual({ ends: 0, rootH: 208, pages: 1 });
}, T);

itA("a phone or tablet export of a note with ink under its last block takes no end block", async () => {
	const UPH: Arm = { ...U, name: "UPH" };
	const u = await runPhone(UPH);
	const inString = (u.m.phone.html.match(/class="handwriting-embed-ink-end"/g) ?? []).length;
	console.log("ROW19 PHONE", UPH.name, JSON.stringify({ pages: u.r.pages, inks: u.r.inks.map(k => [k.page, k.cx, k.y0, k.w, k.h]), ends: u.m.phone.ends, inString, strips: u.m.phone.strips, rootH: u.m.phone.rootH, zoom: u.m.phone.zoom }));
	expect({ strokes: u.m.strokes, strips: u.m.phone.strips > 0 }, "premise: three strokes, the export cut the ink into strips").toEqual({ strokes: 3, strips: true });
	expect({ ends: u.m.phone.ends, inString }).toEqual({ ends: 0, inString: 0 });
	expect(errors, "page errors UPH").toEqual([]);
}, T);

itA("after the export the screen has its layout back: the container's height as before, no end block left", () => {
	const back = Object.fromEntries(ARMS.map(a => { const b = results.get(a.name)!.after; return [a.name, { ends: b.ends, same: b.rootH === b.screenH }]; }));
	expect(back, JSON.stringify(Object.fromEntries(ARMS.map(a => [a.name, results.get(a.name)!.after]))))
		.toEqual(Object.fromEntries(ARMS.map(a => [a.name, { ends: 0, same: true }])));
}, T);
