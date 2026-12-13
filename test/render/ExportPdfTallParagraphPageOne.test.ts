/**
 * An export to PDF of a note whose ink sits on its text rows: the same pages as the same note with no ink, each line on the same
 * page; every stroke on its row; a stroke across a page end prints part on each page; a kept room that fits a page is not cut;
 * a stroke on a picture next to a page end prints on the picture.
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
if (!HAVE_ASAR) console.log("EXPORT-PDF-TALL-PAGE-ONE SKIP: HW_OBSIDIAN_ASAR is unset or missing; every cell in this file is skipped");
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
const SVGNS = "http://www.w3.org/2000/svg";
/** A solid green picture, as a data URL. */
function greenUrl() {
	const c = document.createElement("canvas");
	c.width = 4; c.height = 4;
	const g = c.getContext("2d");
	g.fillStyle = "rgb(0,192,0)"; g.fillRect(0, 0, 4, 4);
	return c.toDataURL("image/png");
}

let cur = null;
function printRead() {
	const root = cur.root;
	// How far the paged layout moved each block down from its top at the screen call, px.
	const moves = cur.tops0 ? cur.els.map((el, i) => r2(el.offsetTop - cur.els[0].offsetTop - cur.tops0[i])) : [];
	return { strips: root.querySelectorAll("svg.handwriting-embed-ink-strip").length, rooms: root.querySelectorAll(".handwriting-embed-ink-room").length,
		held: [...root.children].filter(c => c.style && c.style.breakInside === "avoid").length, moves,
		icons: [...root.querySelectorAll("svg.svg-icon")].filter(e => e.getBoundingClientRect().height > 0).length };
}
window.tbDesk = async (o) => {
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
	// The frontmatter renders as a pre.frontmatter; the app's post-processor hides it and marks its div mod-frontmatter mod-ui.
	let fm = null;
	if (o.fmLines > 0) {
		fm = root.appendChild(document.createElement("div"));
		fm.className = "mod-frontmatter mod-ui";
		const pre = fm.appendChild(document.createElement("pre"));
		pre.className = "frontmatter language-yaml";
		pre.appendChild(document.createElement("code")).textContent = o.source.slice(1, o.fmLines - 1).join("\\n");
		pre.style.display = "none";
	}
	// A host icon as setIcon draws it (svg.svg-icon) into an inline span, 12 px, inside its line's box; hidden at print by a rule as a
	// theme's (app.css has none for a paragraph's icon): its row is read at the screen call and not at the print-media call.
	if (o.iconAt >= 0) document.head.appendChild(document.createElement("style")).textContent = "@media print { .print .svg-icon { display: none; } }";
	// Source lines o.pics are pictures (o.picH[q] px tall), as the app draws an image embed inside a paragraph: an img, or (o.picKind)
	// an inline svg or a canvas.
	const imgs = [];
	const blocks = o.blocks.map(b => {
		const el = root.appendChild(document.createElement("div"));
		const p = el.appendChild(document.createElement("p"));
		o.source.slice(b.start, b.end + 1).forEach((t, j) => {
			if (j) p.appendChild(document.createElement("br"));
			if (b.start + j === o.iconAt) {
				const icon = p.appendChild(document.createElement("span")).appendChild(document.createElementNS(SVGNS, "svg"));
				icon.setAttribute("class", "svg-icon lucide-pencil");
				icon.setAttribute("width", "12"); icon.setAttribute("height", "12"); icon.setAttribute("viewBox", "0 0 24 24");
				icon.style.width = "12px"; icon.style.height = "12px"; icon.style.verticalAlign = "middle";
				const d = icon.appendChild(document.createElementNS(SVGNS, "path"));
				d.setAttribute("d", "M4 20 L20 4"); d.setAttribute("stroke", "currentColor"); d.setAttribute("fill", "none");
			}
			const q = o.pics.indexOf(b.start + j);
			if (q < 0) { p.append(t); return; }
			const span = p.appendChild(document.createElement("span"));
			span.className = o.picKind === "img" ? "internal-embed media-embed image-embed is-loaded" : "internal-embed is-loaded";
			span.setAttribute("src", "pic" + q + ".png");
			let img;
			if (o.picKind === "svg") {
				img = span.appendChild(document.createElementNS(SVGNS, "svg"));
				img.setAttribute("width", "300"); img.setAttribute("height", String(o.picH[q]));
				const fill = img.appendChild(document.createElementNS(SVGNS, "rect"));
				fill.setAttribute("width", "100%"); fill.setAttribute("height", "100%"); fill.setAttribute("fill", "rgb(0,192,0)");
			} else if (o.picKind === "iframe") {
				// A web embed as the app draws one, an iframe; app.css hides every iframe at print.
				img = span.appendChild(document.createElement("iframe"));
				img.setAttribute("width", "300"); img.setAttribute("height", String(o.picH[q]));
				img.style.border = "0"; img.style.verticalAlign = "bottom";
			} else if (o.picKind === "canvas") {
				img = span.appendChild(document.createElement("canvas"));
				img.width = 300; img.height = o.picH[q];
				const g = img.getContext("2d");
				g.fillStyle = "rgb(0,192,0)"; g.fillRect(0, 0, 300, o.picH[q]);
			} else {
				img = span.appendChild(document.createElement("img"));
				img.src = greenUrl();
				img.width = o.picInline ? 12 : 300;
				img.height = o.picH[q];
			}
			if (o.picFloat) img.style.float = o.picFloat;
			imgs[q] = img;
			// An inline picture sits before its line's text.
			if (o.picInline) p.append(t);
		});
		return { el, p, start: b.start, end: b.end };
	});
	for (const img of imgs) if (img instanceof HTMLImageElement) await img.decode();
	await frame();
	const p0 = blocks[0].p.getBoundingClientRect().top;
	const lh = parseFloat(getComputedStyle(blocks[0].p).lineHeight);
	// The top of source line i's row, px from the first block's top: a text row's from its text, the picture's from the picture,
	// a blank row the row under the one above.
	const rowTop = (i) => {
		const q = o.picInline ? -1 : o.pics.indexOf(i);
		if (q >= 0) return imgs[q].getBoundingClientRect().top - p0;
		const b = blocks.find(x => i >= x.start && i <= x.end);
		if (!b) return i < blocks[0].start ? rowTop(i + 1) - lh : rowTop(i - 1) + lh;
		const t = [...b.p.childNodes].filter(n => n.nodeType === 3)[i - b.start - (o.picInline ? 0 : o.pics.filter(x => x >= b.start && x < i).length)];
		const r = document.createRange();
		r.selectNodeContents(t);
		const rc = r.getBoundingClientRect();
		return (rc.top + rc.bottom) / 2 - lh / 2 - p0;
	};
	const anchorOf = (i) => ({ line: i + 1, top: r2(rowTop(i)), key: lineKey(o.source[i]), width: o.column, fontPx: o.fontPx,
		above: aboveOf(newAboveRun(), i + 1, j => lineKey(o.source[j - 1])) });
	// Each stroke 36 px long, 56 px right of the one before: level on its row's middle (the picture's), or from its row's middle
	// to the next row's.
	const strokes = o.marks.map((m, k) => {
		const q = o.picInline ? -1 : o.pics.indexOf(m.at), x0 = 10 + 56 * k, a = anchorOf(m.at), y0 = r2(a.top + (q >= 0 ? o.picH[q] / 2 : lh / 2));
		const y1 = m.reach ? r2(rowTop(m.at + m.reach) + lh / 2) : y0;
		// "stale": an anchor whose line text is not its line's, so a guard fails; "none": no anchor.
		if (m.anchor === "stale") a.key = lineKey("not " + o.source[m.at]);
		const s = stroke("s" + k, seg(x0, y0, x0 + 36, y1), a);
		if (m.anchor === "none") delete s.lineAnchor;
		return s;
	});
	live = strokes;
	const text = o.source.join("\\n");
	const own = [...(fm ? [[fm, 0, o.fmLines - 1]] : []), ...blocks.map(b => [b.el, b.start, b.end])];
	own.forEach(([el, s, e]) => attachEmbedInkOnceReady(el, root, o.path, provide, undefined, false, {
		section: () => ({ text, lineStart: s, lineEnd: e }), cached: () => null }));
	await frame(); await frame();
	// Before the print: whether the note's first block is Line 1's, and that block's top margin, px.
	const firstBlock = [...root.children].find(c => c === fm || blocks.some(b => b.el === c));
	const opening = { first: firstBlock === blocks[0].el, marginTop: parseFloat(getComputedStyle(blocks[0].el).marginTop) };
	cur = { root, print: null };
	window.dispatchEvent(new Event("beforeprint"));
	await frame(); await frame();
	cur.els = blocks.map(b => b.el);
	cur.tops0 = cur.els.map(el => el.offsetTop - cur.els[0].offsetTop);
	// At the screen call: each stroke's drawn box, px from the first block's top.
	const top0 = blocks[0].el.getBoundingClientRect().top;
	const drawn = [...root.querySelectorAll(":scope > svg.handwriting-embed-ink path")].map(p => { const r = p.getBoundingClientRect(); return { top: r2(r.top - top0), bottom: r2(r.bottom - top0) }; });
	const pics = imgs.map(img => r2(img.getBoundingClientRect().top - top0));
	// Made after the plugin's print listener: it reads inside the PDF print, after the plugin's print-media call.
	matchMedia("print").addEventListener("change", e => { if (e.matches && cur && !cur.print) cur.print = printRead(); });
	return { strokes: strokes.length, lh, drawn, pics, opening, screen: printRead() };
};
window.tbEnd = async () => {
	window.dispatchEvent(new Event("afterprint"));
	await frame();
	const print = cur.print;
	teardownEmbedInk();
	document.body.replaceChildren();
	cur = null;
	return { print };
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
	const out = { pages: doc.numPages, lines: {}, twice: [], inks: [], pics: [], texts: [] };
	const R = 4;
	for (let p = 1; p <= doc.numPages; p++) {
		const page = await doc.getPage(p);
		const view = page.view;
		// Each "Line n": its page, its baseline and its left, px from the page's top left.
		const items = (await page.getTextContent()).items;
		out.texts.push(items.filter(t => (t.str ?? "").trim() !== "").length);
		for (const t of items) {
			const m = /^Line (\\d+)$/.exec((t.str ?? "").trim());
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
		// Ink: magenta; a picture: green.
		const n = cw * ch, ink = new Uint8Array(n), pic = new Uint8Array(n);
		for (let i = 0; i < n; i++) {
			const h = hue(d[4 * i], d[4 * i + 1], d[4 * i + 2]);
			ink[i] = near(h, 300) ? 1 : 0;
			pic[i] = near(h, 120) ? 1 : 0;
		}
		out.inks.push(...blobs(ink, cw, ch, R, p, 8));
		out.pics.push(...blobs(pic, cw, ch, R, p, 400));
	}
	await doc.destroy();
	return out;
};
window.ready = true;
`;

// The app's dialog: Letter, portrait, margin code "2" (margins 0 in printToPdfDesktop's options), scale 1.
const SETTINGS = { includeName: true, pageSize: "Letter", landscape: false, margin: "2", downscalePercent: 100 };
const pdfOptions = { format: "Letter", landscape: false, margin: { top: "0", right: "0", bottom: "0", left: "0" }, printBackground: true, scale: 1 };
/** Letter at 96 px an inch, margins 0, scale 1: one page's height in the PDF read's px. */
const PAGE_PX = 1056;
/** Half a point in the PDF read's px. */
const HALF_PT = 0.5 / 0.75;

interface Ink { page: number; x0: number; y0: number; x1: number; y1: number; cx: number; cy: number; count: number }
interface Row { page: number; base: number; x: number }
interface PdfRead { pages: number; lines: Record<number, Row>; twice: number[]; inks: Ink[]; pics: Ink[]; texts: number[] }
type W = Window & { tbDesk(o: unknown): Promise<any>; tbEnd(): Promise<any>; readInk(u: string): Promise<PdfRead> };

const FM = ["---", "handwriting-page-id: 6a670000-0000-4000-8000-0000000a0002", "---"];
/**
 * A stroke: level on "Line n" (`reach`: from that row's middle to the middle of the row `reach` rows down), level on blank row
 * `room` of the kept run, level on blank row `open` of the run the note opens with, or level across picture `pic`'s middle.
 * `anchor` on a line mark: "stale", an anchor that fails a guard; "none", no anchor.
 */
type Mark = { line: number; reach?: number; anchor?: "stale" | "none" } | { room: number } | { open: number } | { pic: number };
/**
 * As the Rogue notes: "Line 1".."Line lead" as one paragraph, an empty line (`room` empty lines), then "Line lead+1".."Line lead+rows".
 * `open`: that many empty lines before "Line 1". `tail`: an empty line and a third paragraph of that many lines after the second.
 * `fm: false`: no frontmatter. `pic`: pictures `h[0]`, `h[1]`.. px tall, each a line of the second paragraph, after its first `at` lines.
 * `pic.float`: each picture floated that way. `pic.inline`: each picture 12 px wide, first on the second paragraph's lines from its `at`-th.
 * `pic.kind`: each picture an inline svg, a canvas or a web embed (an iframe), 300 px wide, in place of an img. `icon`: a host icon first on "Line icon".
 */
interface Arm { name: string; rows: number; lead?: number; room?: number; open?: number; tail?: number; fm?: boolean; pic?: { at: number; h: number[]; float?: string; inline?: boolean; kind?: "svg" | "canvas" | "iframe" }; icon?: number; marks: Mark[] }

function note(a: Arm) {
	const inline = a.pic?.inline === true;
	const lead = a.lead ?? 30, tail = a.tail ?? 0, head = a.fm === false ? [] : FM, p = inline ? 0 : a.pic?.h.length ?? 0;
	const run = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, k) => `Line ${from + k}`);
	const sep = Array.from({ length: a.room ?? 1 }, () => "");
	const opening = Array.from({ length: a.open ?? 0 }, () => "");
	const end = lead + a.rows, last = tail > 0 ? ["", ...run(end + 1, end + tail)] : [];
	const body = run(lead + 1, end);
	if (a.pic && !inline) body.splice(a.pic.at, 0, ...a.pic.h.map((_, q) => `![[pic${q}.png]]`));
	const source = [...head, ...opening, ...run(1, lead), ...sep, ...body, ...last, ""];
	const f = head.length + opening.length, second = f + lead + sep.length, third = second + a.rows + p + 1;
	const pics = a.pic ? a.pic.h.map((_, q) => second + a.pic!.at + q) : [];
	const at = (m: Mark) => "pic" in m ? pics[m.pic]! : "open" in m ? head.length + m.open - 1 : "room" in m ? f + lead + m.room
		: m.line <= lead ? f + m.line - 1 : m.line <= end ? second + m.line - lead - 1 + (a.pic && m.line - lead - 1 >= a.pic.at ? p : 0) : third + m.line - end - 1;
	const blocks = [{ start: f, end: f + lead - 1 }, { start: second, end: second + a.rows + p - 1 }, ...(tail > 0 ? [{ start: third, end: third + tail - 1 }] : [])];
	return { path: `${a.name}.md`, title: a.name, source, fmLines: head.length, blocks, pics, picH: a.pic?.h ?? [], picFloat: a.pic?.float ?? "", picInline: inline,
		picKind: a.pic?.kind ?? "img", iconAt: a.icon === undefined ? -1 : at({ line: a.icon }),
		marks: a.marks.map((m) => ({ at: at(m), reach: "line" in m ? m.reach ?? 0 : 0, anchor: "line" in m ? m.anchor ?? null : null })), column: 670, fontPx: 12, settings: SETTINGS };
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
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "exportPdfTallPage.ts" },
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

interface Run { arm: Arm; mounted: { strokes: number; lh: number; drawn: Array<{ top: number; bottom: number }>; pics: number[]; opening: { first: boolean; marginTop: number }; screen: { icons: number } }; print: { strips: number; rooms: number; held: number; moves: number[]; icons: number } | null; r: PdfRead }
const runs = new Map<string, Run>();

/** One export on a fresh page, as the app makes it: the screen call, then the PDF print with the print-media call inside it. Once per arm. */
async function run(a: Arm): Promise<Run> {
	const had = runs.get(a.name);
	if (had) return had;
	const page = await openPage(a.name);
	try {
		const mounted = await page.evaluate((o) => (window as unknown as W).tbDesk(o), note(a));
		const pdf = await page.pdf(pdfOptions);
		const { print } = await page.evaluate(() => (window as unknown as W).tbEnd());
		const out: Run = { arm: a, mounted, print, r: await readPdf(a.name, pdf) };
		runs.set(a.name, out);
		console.log("TALL READ", a.name, JSON.stringify({ pages: out.r.pages, texts: out.r.texts, print, lastOnPage: lastOnPage(out.r), inks: out.r.inks }));
		console.log("TALL ROWS", a.name, Object.entries(out.r.lines).map(([n, row]) => `${n}:${row.page}:${row.base}`).join(" "));
		return out;
	} finally {
		await page.close();
	}
}

/** The last "Line n" on each page. */
function lastOnPage(r: PdfRead): number[] {
	const out: number[] = [];
	for (const [n, row] of Object.entries(r.lines)) out[row.page - 1] = Math.max(out[row.page - 1] ?? 0, Number(n));
	return out;
}
/** Each line's page, "Line n" -> page. */
const pageOf = (r: PdfRead) => Object.fromEntries(Object.entries(r.lines).map(([n, row]) => [n, row.page]));

const T0: Arm = { name: "t0", rows: 40, marks: [] };
const T1: Arm = { name: "t1", rows: 40, marks: [{ line: 5 }, { line: 32 }, { line: 50 }, { line: 70 }] };
const P0: Arm = { name: "p0", rows: 80, marks: [] };
const P1: Arm = { name: "p1", rows: 80, marks: [{ line: 5 }, { line: 32 }, { line: 70 }, { line: 110 }] };
// A paragraph over three pages: two page ends inside it.
const Q0: Arm = { name: "q0", rows: 140, marks: [] };
const Q1: Arm = { name: "q1", rows: 140, marks: [{ line: 5 }, { line: 32 }, { line: 100 }, { line: 160 }] };

/** t0's last line on page 1: the row the page cuts under. */
async function cutRow(): Promise<number> {
	const t0 = await run(T0);
	return lastOnPage(t0.r)[0]!;
}
/**
 * On `rows`, cut under Line k: a stroke from Line k's middle to the next row's and one to the middle 3 rows down, each with its
 * twin on rows no page end meets (33 to 34, 36 to 39), and a second twin of the short one (40 to 41) for the reader's noise.
 */
function cutArm(name: string, rows: number, k: number): Arm {
	return { name, rows, marks: [{ line: 5 }, { line: 33, reach: 1 }, { line: k, reach: 1 }, { line: 40, reach: 1 }, { line: 36, reach: 3 }, { line: k, reach: 3 }] };
}
/** The lead runs to 4 lines above t0's cut row, then a kept run of 10 empty lines, ink on its 2nd and 9th, then a short paragraph. */
async function roomArm(): Promise<Arm> {
	const k = await cutRow();
	return { name: "r1", lead: k - 4, room: 10, rows: 10, marks: [{ line: 5 }, { room: 1 }, { room: 8 }] };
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

function premises(u: Run, label: string): void {
	const a = u.arm, want = (a.lead ?? 30) + a.rows + (a.tail ?? 0);
	const missing = Array.from({ length: want }, (_, k) => k + 1).filter((n) => !u.r.lines[n]);
	expect({ strokes: u.mounted.strokes, errors, twice: u.r.twice, missing }, `premise ${label}: every stroke mounted, no page errors, every line read once`)
		.toEqual({ strokes: a.marks.length, errors: [], twice: [], missing: [] });
}

itA("a note whose ink sits on text rows prints the same pages, each line on the same page, as the same note with no ink", async () => {
	const [t0, t1, p0, p1, q0, q1] = [await run(T0), await run(T1), await run(P0), await run(P1), await run(Q0), await run(Q1)];
	for (const u of [t0, t1, p0, p1, q0, q1]) premises(u, u.arm.name);
	expect({ first: t0.r.lines[31]!.page, last: t0.r.lines[70]!.page }, "premise: with no ink the tall paragraph starts on page 1 and ends on page 2").toEqual({ first: 1, last: 2 });
	expect({ first: p0.r.lines[31]!.page, last: p0.r.lines[110]!.page }, "premise: with no ink the page-tall paragraph starts on page 1 and ends on page 2").toEqual({ first: 1, last: 2 });
	expect({ first: q0.r.lines[31]!.page, last: q0.r.lines[170]!.page >= 3 }, "premise: with no ink the longest paragraph starts on page 1 and runs over three pages").toEqual({ first: 1, last: true });
	expect({ pages: t1.r.pages, lines: pageOf(t1.r) }, `tall: ${JSON.stringify(lastOnPage(t1.r))} against ${JSON.stringify(lastOnPage(t0.r))}`).toEqual({ pages: t0.r.pages, lines: pageOf(t0.r) });
	expect({ pages: p1.r.pages, lines: pageOf(p1.r) }, `page-tall: ${JSON.stringify(lastOnPage(p1.r))} against ${JSON.stringify(lastOnPage(p0.r))}`).toEqual({ pages: p0.r.pages, lines: pageOf(p0.r) });
	expect({ pages: q1.r.pages, lines: pageOf(q1.r) }, `three pages: ${JSON.stringify(lastOnPage(q1.r))} against ${JSON.stringify(lastOnPage(q0.r))}`).toEqual({ pages: q0.r.pages, lines: pageOf(q0.r) });
}, T);

itA("every level stroke prints once, on its line's page, within half a point of its row; no other ink", async () => {
	for (const arm of [T1, P1, Q1]) {
		const u = await run(arm);
		premises(u, arm.name);
		const dx = dxOf(u.r);
		expect(Number.isFinite(dx), `premise ${arm.name}: the Line 5 stroke is read`).toBe(true);
		const ref = blobsOf(u.r, 0, dx)[0]!;
		const c = ref.cy - u.r.lines[5]!.base;
		const got = arm.marks.map((m, k) => {
			const n = (m as { line: number }).line, row = u.r.lines[n]!, b = blobsOf(u.r, k, dx);
			return { n, blobs: b.length, page: b[0]?.page, off: b.length === 1 ? Math.abs(b[0]!.cy - row.base - c) <= HALF_PT : b.map((x) => Math.round((x.cy - row.base - c) * 100) / 100) };
		});
		const want = arm.marks.map((m) => { const n = (m as { line: number }).line; return { n, blobs: 1, page: u.r.lines[n]!.page, off: true }; });
		expect({ got, inks: u.r.inks.length }, `${arm.name}: ${JSON.stringify(u.r.inks)}`).toEqual({ got: want, inks: arm.marks.length });
	}
}, T);

/**
 * Arm `u`, cut under Line k: each stroke across the cut prints one part on Line k's page and one on the next, the parts adding up
 * to its twin's ink within the reader's noise (twice the two short twins' difference, at least 2 %), the top part's top as far
 * from Line k's baseline as the twin's from its first row's, the foot part's foot as far from its last row's.
 */
function holdsCut(u: Run, k: number, none: Run): void {
	const dx = dxOf(u.r);
	const [twin, cut, twin2, longTwin, longCut] = [1, 2, 3, 4, 5].map((s) => blobsOf(u.r, s, dx));
	const noise = twin!.length === 1 && twin2!.length === 1 ? Math.abs(twin![0]!.count - twin2![0]!.count) : NaN;
	console.log("TALL CUT", u.arm.name, JSON.stringify({ k, twin, twin2, cut, longTwin, longCut, noise }));
	const page = u.r.lines[k]!.page;
	const r = (v: number) => Math.round(v * 100) / 100;
	for (const [label, parts, whole, reach, from] of [["short", cut!, twin!, 1, 33], ["3 rows", longCut!, longTwin!, 3, 36]] as const) {
		expect({ parts: parts.length, pages: parts.map((b) => b.page) }, `${u.arm.name} ${label}: the parts of the stroke across the cut: ${JSON.stringify(parts)}`).toEqual({ parts: 2, pages: [page, page + 1] });
		expect(whole.length, `premise ${u.arm.name} ${label}: the twin prints whole: ${JSON.stringify(u.r.inks)}`).toBe(1);
		const sum = parts.reduce((s, b) => s + b.count, 0);
		expect(Math.abs(sum - whole[0]!.count) <= Math.max(2 * noise, 0.02 * whole[0]!.count), `${u.arm.name} ${label}: the parts add up to the uncut stroke's ink: ${sum} against ${whole[0]!.count}, noise ${noise}`).toBe(true);
		const want = { top: r(whole[0]!.y0 - u.r.lines[from]!.base), foot: r(whole[0]!.y1 - u.r.lines[from + reach]!.base) };
		const at = { top: r(parts[0]!.y0 - u.r.lines[k]!.base), foot: r(parts[1]!.y1 - u.r.lines[k + reach]!.base) };
		expect({ top: Math.abs(at.top - want.top) <= HALF_PT, foot: Math.abs(at.foot - want.foot) <= HALF_PT }, `${u.arm.name} ${label}: each part on its rows: ${JSON.stringify({ at, want })}`).toEqual({ top: true, foot: true });
	}
	expect({ k: u.r.lines[k]!.page, next: u.r.lines[k + 1]!.page }, `premise ${u.arm.name}: the page cuts under Line ${k}`).toEqual({ k: page, next: page + 1 });
	expect({ lines: pageOf(u.r) }, `premise ${u.arm.name}: the note with the strokes across the cut prints its lines as the note with no ink`).toEqual({ lines: pageOf(none.r) });
}

itA("a stroke across the cut row prints part on each page, the parts on their rows, adding up to the same stroke uncut", async () => {
	const t0 = await run(T0), k = await cutRow();
	const u = await run(cutArm("c1", 40, k));
	premises(u, "c1");
	holdsCut(u, k, t0);
	// The second page end inside a paragraph over three pages: the rows below it moved by both page ends' room.
	const q0 = await run(Q0), k2 = lastOnPage(q0.r)[1]!;
	const v = await run(cutArm("c2", 140, k2));
	premises(v, "c2");
	holdsCut(v, k2, q0);
}, T);

itA("a kept room that does not fit the rest of a page but fits a page prints whole on the next page", async () => {
	const a = await roomArm();
	const u = await run(a);
	premises(u, "r1");
	const lead = a.lead!, lh = u.mounted.lh;
	expect(u.print?.rooms, "premise: the kept run's room is held in a box at the print call").toBe(1);
	const dx = dxOf(u.r);
	const [first, last] = [blobsOf(u.r, 1, dx), blobsOf(u.r, 2, dx)];
	const d = u.mounted.drawn;
	const screen = Math.round((d[2]!.top + d[2]!.bottom - d[1]!.top - d[1]!.bottom) / 2 * 100) / 100;
	console.log("TALL ROOM", JSON.stringify({ lead, lh, leadRow: u.r.lines[lead], next: u.r.lines[lead + 1], first, last, drawn: d, screen }));
	expect({ first: first.length, last: last.length, pages: [first[0]?.page, last[0]?.page], next: u.r.lines[lead + 1]!.page },
		`the room's two strokes, each once, on the page of the line after the room: ${JSON.stringify(u.r.inks)}`).toEqual({ first: 1, last: 1, pages: [2, 2], next: 2 });
	expect(Math.abs(last[0]!.cy - first[0]!.cy - screen) <= HALF_PT, `the room's rows as on screen: ${last[0]!.cy - first[0]!.cy} against ${screen}`).toBe(true);
	expect(u.r.lines[lead]!.page, "premise: the lead's last line prints on page 1").toBe(1);
	expect(u.r.lines[lead]!.base + 10 * lh > PAGE_PX, "premise: the room does not fit what is left of page 1").toBe(true);
}, T);

const rr = (v: number) => Math.round(v * 100) / 100;
/**
 * T1's paragraphs and a short third one. From the cut paragraph's last line (Line 70, page 2), one stroke to the middle of the
 * empty row under it and one to the third paragraph's first row; each has a twin drawn the same way from Line 30 (page 1, the
 * paragraph above).
 */
const F1: Arm = { name: "f1", rows: 40, tail: 3, marks: [{ line: 5 }, { line: 30, reach: 1 }, { line: 70, reach: 1 }, { line: 30, reach: 2 }, { line: 70, reach: 2 }] };
/** T1 opening with a kept run of 4 empty lines, ink on its 2nd; `f2n` the same note with no frontmatter, so Line 1's block is the first. */
const F2: Arm = { name: "f2", rows: 40, open: 4, marks: [{ line: 5 }, { open: 2 }, { line: 32 }, { line: 50 }, { line: 70 }] };
const F2N: Arm = { ...F2, name: "f2n", fm: false };

itA("a stroke from a cut paragraph's last line toward the next paragraph prints once, on its rows, as its twin above the cut", async () => {
	const u = await run(F1);
	premises(u, "f1");
	const r = u.r, dx = dxOf(r);
	expect({ first: r.lines[31]!.page, last: r.lines[70]!.page, next: r.lines[71]!.page, twin: [r.lines[30]!.page, r.lines[31]!.page] },
		"premise f1: the tall paragraph starts on page 1 and ends on page 2, the short one after it on page 2; the twins' rows on page 1").toEqual({ first: 1, last: 2, next: 2, twin: [1, 1] });
	const by = u.print?.moves[2];
	expect(by !== undefined && by >= 2, `premise f1: the page end moved the third paragraph down at least 2 px: ${JSON.stringify(u.print)}`).toBe(true);
	expect(Number.isFinite(dx), "premise f1: the Line 5 stroke is read").toBe(true);
	const got = ([[1, 2, 1], [3, 4, 2]] as const).map(([t, s, reach]) => {
		const twin = blobsOf(r, t, dx), cut = blobsOf(r, s, dx), foot = (n: number) => (reach === 2 ? n + 1 : n);
		const want = twin.length === 1 ? { top: rr(twin[0]!.y0 - r.lines[30]!.base), foot: rr(twin[0]!.y1 - r.lines[foot(30)]!.base) } : null;
		const at = cut.length === 1 ? { top: rr(cut[0]!.y0 - r.lines[70]!.base), foot: rr(cut[0]!.y1 - r.lines[foot(70)]!.base) } : null;
		return { reach, blobs: [twin.length, cut.length], page: cut[0]?.page, rows: want && at && Math.abs(at.top - want.top) <= HALF_PT && Math.abs(at.foot - want.foot) <= HALF_PT ? true : { at, want } };
	});
	expect({ got, inks: r.inks.length }, `f1, moved ${by} px: ${JSON.stringify(r.inks)}`)
		.toEqual({ got: [{ reach: 1, blobs: [1, 1], page: 2, rows: true }, { reach: 2, blobs: [1, 1], page: 2, rows: true }], inks: F1.marks.length });
}, T);

itA("a note that opens with a kept room prints its cut paragraph's ink on its rows", async () => {
	const t1 = await run(T1);
	for (const arm of [F2, F2N]) {
		const u = await run(arm), n = arm.name;
		premises(u, n);
		const r = u.r, lh = u.mounted.lh;
		expect({ first: r.lines[31]!.page, last: r.lines[70]!.page }, `premise ${n}: the tall paragraph starts on page 1 and ends on page 2`).toEqual({ first: 1, last: 2 });
		expect(r.lines[1]!.base - t1.r.lines[1]!.base >= 2 * lh, `premise ${n}: the opening room is kept: Line 1 at ${r.lines[1]!.base}, with no room ${t1.r.lines[1]!.base}`).toBe(true);
		if (arm.fm === false) {
			const o = u.mounted.opening;
			expect({ first: o.first, room: o.marginTop >= 2 * lh }, `premise ${n}: Line 1's block is the first and holds the opening room in its top margin: ${JSON.stringify(o)}, row ${lh}`).toEqual({ first: true, room: true });
		}
		const dx = dxOf(r);
		expect(Number.isFinite(dx), `premise ${n}: the Line 5 stroke is read`).toBe(true);
		const c = blobsOf(r, 0, dx)[0]!.cy - r.lines[5]!.base;
		const got = arm.marks.map((m, k) => {
			const b = blobsOf(r, k, dx);
			if (!("line" in m)) return { k, blobs: b.length, page: b[0]?.page, on: b.length === 1 && b[0]!.cy < r.lines[1]!.base };
			const row = r.lines[m.line]!;
			return { k, blobs: b.length, page: b[0]?.page, on: b.length === 1 ? Math.abs(b[0]!.cy - row.base - c) <= HALF_PT : b.map((x) => rr(x.cy - row.base - c)) };
		});
		const want = arm.marks.map((m, k) => ({ k, blobs: 1, page: "line" in m ? r.lines[m.line]!.page : 1, on: true }));
		expect({ got, inks: r.inks.length }, `${n}: ${JSON.stringify(r.inks)}`).toEqual({ got: want, inks: arm.marks.length });
	}
}, T);

/** The pictures read in the PDF, in reading order. */
const picsOf = (r: PdfRead) => [...r.pics].sort((p, q) => p.page - q.page || p.y0 - q.y0);
/**
 * A note with pictures: every stroke once, on its page; a text stroke on its row as the Line 5 stroke; a stroke on a picture as
 * far under that picture's top as on screen, within half a point.
 */
function holdsOnPicture(u: Run, n: string): void {
	const r = u.r, m = u.mounted, dx = dxOf(r), pics = picsOf(r), want = u.arm.pic!.h.length;
	expect({ dx: Number.isFinite(dx), pics: pics.length, screen: m.pics.length }, `premise ${n}: the Line 5 stroke is read, each picture prints once: ${JSON.stringify(r.pics)}`)
		.toEqual({ dx: true, pics: want, screen: want });
	const c = blobsOf(r, 0, dx)[0]!.cy - r.lines[5]!.base;
	const got = u.arm.marks.map((mk, k) => {
		const b = blobsOf(r, k, dx);
		if ("pic" in mk) {
			const pic = pics[mk.pic]!, d = m.drawn[k]!, screen = rr((d.top + d.bottom) / 2 - m.pics[mk.pic]!);
			const at = b.length === 1 ? rr(b[0]!.cy - pic.y0) : null;
			return { k, blobs: b.length, page: b[0]?.page === pic.page, on: at !== null && Math.abs(at - screen) <= HALF_PT ? true : { at, screen } };
		}
		const row = r.lines[(mk as { line: number }).line]!;
		return { k, blobs: b.length, page: b[0]?.page === row.page, on: b.length === 1 ? Math.abs(b[0]!.cy - row.base - c) <= HALF_PT : b.map((x) => rr(x.cy - row.base - c)) };
	});
	console.log("TALL PIC", n, JSON.stringify({ got, pics, screenPicTops: m.pics }));
	expect({ got, inks: r.inks.length }, `${n}: ${JSON.stringify({ pics, inks: r.inks })}`)
		.toEqual({ got: u.arm.marks.map((_, k) => ({ k, blobs: 1, page: true, on: true })), inks: u.arm.marks.length });
}

/** Under a 40-line paragraph, Line 41, Line 42 and a 300 px picture as one paragraph: the picture does not fit on page 1. */
const PL1: Arm = { name: "pl1", lead: 40, rows: 2, tail: 3, pic: { at: 2, h: [300] }, marks: [{ line: 5 }, { pic: 0 }, { line: 42 }] };

itA("a picture last in its paragraph, the page end above it: the stroke on the picture prints on the picture", async () => {
	const u = await run(PL1);
	premises(u, "pl1");
	const pic = u.r.pics.find((p) => p.page === 2);
	expect({ lead: u.r.lines[40]!.page, pic: pic !== undefined }, `premise pl1: the page end falls between Line 40 and the picture: ${JSON.stringify(u.r.pics)}, Line 42 ${JSON.stringify(u.r.lines[42])}`)
		.toEqual({ lead: 1, pic: true });
	holdsOnPicture(u, "pl1");
}, T);

/** Two pictures first in a paragraph, the page end right under them. */
itA("pictures first in their paragraph, the page end under them: each stroke on a picture prints on its picture", async () => {
	// Where the second picture's top prints with no ink; in the inked note it ends 15 px over page 1's foot, Line 31 on page 2.
	const cal = await run({ name: "pf0", lead: 30, rows: 3, tail: 3, pic: { at: 0, h: [40, 100] }, marks: [] });
	const cp = picsOf(cal.r), top = cp[1]?.y0;
	expect({ pages: cp.map((p) => p.page), room: top !== undefined && PAGE_PX - top - 15 >= 100 }, `premise pf0: both calibration pictures print on page 1, room under them: ${JSON.stringify(cp)}`)
		.toEqual({ pages: [1, 1], room: true });
	const h = Math.round(PAGE_PX - top! - 15);
	const u = await run({ name: "pf1", lead: 30, rows: 3, tail: 3, pic: { at: 0, h: [40, h] }, marks: [{ line: 5 }, { pic: 0 }, { pic: 1 }, { line: 32 }] });
	premises(u, "pf1");
	expect({ pics: picsOf(u.r).map((p) => p.page), under: u.r.lines[31]!.page }, `premise pf1: both pictures (40 and ${h} px) on page 1, Line 31 on page 2: ${JSON.stringify(u.r.pics)}`)
		.toEqual({ pics: [1, 1], under: 2 });
	holdsOnPicture(u, "pf1");
}, T);

/** F2N's opening room; on Line 50, in the cut paragraph, a stroke whose anchor fails a guard and its twin with no anchor. */
const F2S: Arm = { ...F2N, name: "f2s", marks: [{ line: 5 }, { open: 2 }, { line: 50, anchor: "stale" }, { line: 50, anchor: "none" }] };

itA("a note that opens with a kept room: a stroke whose anchor fails a guard prints where its twin with no anchor does", async () => {
	const u = await run(F2S);
	premises(u, "f2s");
	const r = u.r, lh = u.mounted.lh, o = u.mounted.opening, dx = dxOf(r);
	expect({ first: r.lines[31]!.page, last: r.lines[70]!.page }, "premise f2s: the tall paragraph starts on page 1 and ends on page 2").toEqual({ first: 1, last: 2 });
	expect({ first: o.first, room: o.marginTop >= 2 * lh }, `premise f2s: Line 1's block is the first and holds the opening room in its top margin: ${JSON.stringify(o)}, row ${lh}`).toEqual({ first: true, room: true });
	expect(Number.isFinite(dx), "premise f2s: the Line 5 stroke is read").toBe(true);
	const stale = blobsOf(r, 2, dx), bare = blobsOf(r, 3, dx), one = stale.length === 1 && bare.length === 1;
	expect({ blobs: [stale.length, bare.length], page: one && stale[0]!.page === bare[0]!.page, dy: one ? Math.abs(stale[0]!.cy - bare[0]!.cy) <= HALF_PT || rr(stale[0]!.cy - bare[0]!.cy) : null }, `f2s: ${JSON.stringify(r.inks)}`)
		.toEqual({ blobs: [1, 1], page: true, dy: true });
}, T);

/** A 200 px picture floated right after Line 45 of T0's second paragraph, its foot under page 1's end. */
const FLOAT = { at: 15, h: [200], float: "right" };

itA("a picture floated beside a paragraph a page end cuts: a stroke across the cut prints part on each page, on its rows", async () => {
	const none = await run({ name: "fl0", rows: 40, pic: FLOAT, marks: [] }), k = lastOnPage(none.r)[0]!;
	const u = await run({ ...cutArm("fl1", 40, k), pic: FLOAT });
	premises(u, "fl1");
	console.log("TALL FLOAT", JSON.stringify({ k, pics: u.r.pics, screenPicTops: u.mounted.pics, print: u.print }));
	expect({ pic: u.r.lines[45]!.page, k: k > 45, last: u.r.lines[70]!.page }, `premise fl1: the picture's line on page 1, the cut under it: ${JSON.stringify(u.r.pics)}`).toEqual({ pic: 1, k: true, last: 2 });
	holdsCut(u, k, none);
}, T);

itA("a small picture first on the first line a page end moves: a stroke across the cut prints its parts as with no picture", async () => {
	const t0 = await run(T0), k = await cutRow();
	const c1 = await run(cutArm("c1", 40, k));
	const u = await run({ ...cutArm("c1p", 40, k), pic: { at: k - 30, h: [6], inline: true } });
	premises(u, "c1p");
	expect({ k: u.r.lines[k]!.page, next: u.r.lines[k + 1]!.page, pics: picsOf(u.r).map((p) => p.page) }, `premise c1p: the page cuts under Line ${k}, the picture on page 2: ${JSON.stringify(u.r.pics)}`)
		.toEqual({ k: 1, next: 2, pics: [2] });
	// Each cut stroke's top part's foot from Line k's baseline, its foot part's top from Line k+1's.
	const ends = (v: Run, s: number) => {
		const b = blobsOf(v.r, s, dxOf(v.r));
		return b.length === 2 ? { foot: rr(b[0]!.y1 - v.r.lines[k]!.base), top: rr(b[1]!.y0 - v.r.lines[k + 1]!.base) } : null;
	};
	const got = [2, 5].map((s) => {
		const was = ends(c1, s), now = ends(u, s);
		return { s, same: was !== null && now !== null && Math.abs(now.foot - was.foot) <= HALF_PT && Math.abs(now.top - was.top) <= HALF_PT ? true : { now, was } };
	});
	expect(got, `c1p against c1, cut under Line ${k}: ${JSON.stringify(u.r.inks)}`).toEqual([{ s: 2, same: true }, { s: 5, same: true }]);
	holdsCut(u, k, t0);
}, T);

/** PL1 with its picture drawn as `kind`: the page end above the picture, the stroke on it prints on it. */
async function lastPicture(kind: "svg" | "canvas", n: string): Promise<void> {
	const u = await run({ ...PL1, name: n, pic: { ...PL1.pic!, kind } });
	premises(u, n);
	const pic = u.r.pics.find((p) => p.page === 2);
	expect({ lead: u.r.lines[40]!.page, pic: pic !== undefined }, `premise ${n}: the page end falls between Line 40 and the picture: ${JSON.stringify(u.r.pics)}, Line 42 ${JSON.stringify(u.r.lines[42])}`)
		.toEqual({ lead: 1, pic: true });
	holdsOnPicture(u, n);
}

itA("a picture drawn as an svg, last in its paragraph, the page end above it: the stroke on the picture prints on the picture", async () => {
	await lastPicture("svg", "pl1s");
}, T);

itA("a picture drawn as a canvas, last in its paragraph, the page end above it: the stroke on the picture prints on the picture", async () => {
	await lastPicture("canvas", "pl1c");
}, T);

itA("a host icon in a paragraph a page end cuts, shown on screen and hidden at print: the block is cut as with no icon", async () => {
	const t0 = await run(T0), k = await cutRow();
	const c1 = await run(cutArm("c1", 40, k));
	const none = await run({ name: "ic0", rows: 40, icon: 45, marks: [] });
	const u = await run({ ...cutArm("ic1", 40, k), icon: 45 });
	premises(u, "ic1");
	const moved = u.mounted.drawn.map((d, s) => Math.abs(d.top - c1.mounted.drawn[s]!.top) <= 0.5 ? true : { s, ic1: d.top, c1: c1.mounted.drawn[s]!.top });
	expect({ lines: pageOf(none.r), moved, shown: u.mounted.screen.icons, printed: u.print?.icons, above: 45 < k },
		`premise ic1: the icon moves no row on screen and prints its lines as t0, the icon (above the cut under Line ${k}) read at the screen call and not at print`)
		.toEqual({ lines: pageOf(t0.r), moved: c1.mounted.drawn.map(() => true), shown: 1, printed: 0, above: true });
	expect(u.print?.strips, `ic1: the cut block draws its strips as c1's: ${JSON.stringify({ ic1: u.print, c1: c1.print })}`).toBe(c1.print?.strips);
	holdsCut(u, k, t0);
}, T);

/**
 * A paragraph a page end cuts (Lines 1 to 8 past t0's cut row), a kept run of 6 empty lines under it with ink on its 3rd, then a
 * short paragraph. Strokes: Line 5; a twin from Line 30 to the row under it (page 1, no page end near); from the cut paragraph's
 * last line to the run's first row; level on that last line; level on the run's 3rd row; level on the short paragraph's first line.
 */
itA("a kept room under a paragraph a page end cuts: the paragraph's last-line ink prints once, on its rows", async () => {
	const k = await cutRow(), lead = k + 8;
	const a: Arm = { name: "f3", lead, room: 6, rows: 3, marks: [{ line: 5 }, { line: 30, reach: 1 }, { line: lead, reach: 1 }, { line: lead }, { room: 3 }, { line: lead + 1 }] };
	const u = await run(a);
	premises(u, "f3");
	const r = u.r, lh = u.mounted.lh, dx = dxOf(r), d = u.mounted.drawn, cut = lastOnPage(r)[0]!;
	expect({ first: r.lines[1]!.page, last: r.lines[lead]!.page, twin: [r.lines[30]!.page, r.lines[31]!.page], cut: cut > 31 && cut < lead },
		`premise f3: the paragraph Lines 1-${lead} is cut across pages 1 and 2 (page 1 ends at Line ${cut}); the twin's rows on page 1`).toEqual({ first: 1, last: 2, twin: [1, 1], cut: true });
	const gap = rr(r.lines[lead + 1]!.base - r.lines[lead]!.base);
	expect({ rooms: u.print?.rooms, next: r.lines[lead + 1]!.page, gap: gap > 3 * lh }, `premise f3: the kept run's room is held at the print call, under Line ${lead} on page 2: Line ${lead + 1} ${gap} px under it, row ${lh}`)
		.toEqual({ rooms: 1, next: 2, gap: true });
	// How far the page end moved the paragraph's rows below it: Line lead's baseline on page 2 against Line 1's, less the rows between.
	const by = rr(PAGE_PX + r.lines[lead]!.base - r.lines[1]!.base - (lead - 1) * lh);
	expect({ by: by >= 2, block: (u.print?.moves[1] ?? 0) >= 2 }, `premise f3: the page end moved Line ${lead} and the block under the room down at least 2 px: by ${by}, ${JSON.stringify(u.print)}`)
		.toEqual({ by: true, block: true });
	expect(Number.isFinite(dx), "premise f3: the Line 5 stroke is read").toBe(true);
	const c = blobsOf(r, 0, dx)[0]!.cy - r.lines[5]!.base;
	const tw = blobsOf(r, 1, dx), dn = blobsOf(r, 2, dx).sort((p, q) => p.y0 - q.y0);
	const want = tw.length === 1 ? { top: rr(tw[0]!.y0 - r.lines[30]!.base), foot: rr(tw[0]!.y1 - r.lines[30]!.base) } : null;
	const at = dn.length > 0 ? { top: rr(dn[0]!.y0 - r.lines[lead]!.base), foot: rr(dn[dn.length - 1]!.y1 - r.lines[lead]!.base) } : null;
	console.log("TALL F3", JSON.stringify({ k, lead, cut, by, lh, gap, c, want, at, tw, dn, drawn: d, print: u.print }));
	expect({ twin: tw.length, page: dn[0]?.page, top: want !== null && at !== null && Math.abs(at.top - want.top) <= HALF_PT },
		`premise f3: the stroke from Line ${lead} prints its top on its row on page 2, placed ${by} px lower with it: ${JSON.stringify({ at, want })}`).toEqual({ twin: 1, page: 2, top: true });
	const level = (s: number, n: number) => {
		const b = blobsOf(r, s, dx), row = r.lines[n]!;
		return { s, blobs: b.length, page: b[0]?.page, on: b.length === 1 && Math.abs(b[0]!.cy - row.base - c) <= HALF_PT ? true : b.map((x) => rr(x.cy - row.base - c)) };
	};
	const mid = (s: number) => (d[s]!.top + d[s]!.bottom) / 2;
	const rm = blobsOf(r, 4, dx), screen = rr(mid(4) - mid(3)), lastMid = r.lines[lead]!.base + c;
	const got = [
		level(0, 5),
		{ s: 1, blobs: tw.length, page: tw[0]?.page, on: true },
		{ s: 2, blobs: dn.length, page: dn[0]?.page, on: want !== null && at !== null && Math.abs(at.top - want.top) <= HALF_PT && Math.abs(at.foot - want.foot) <= HALF_PT ? true : { at, want } },
		level(3, lead),
		{ s: 4, blobs: rm.length, page: rm[0]?.page, on: rm.length === 1 && Math.abs(rm[0]!.cy - lastMid - screen) <= HALF_PT ? true : { at: rm.map((x) => rr(x.cy - lastMid)), screen } },
		level(5, lead + 1),
	];
	expect({ got, inks: r.inks.length }, `f3, moved ${by} px: ${JSON.stringify(r.inks)}`)
		.toEqual({ got: [{ s: 0, blobs: 1, page: 1, on: true }, { s: 1, blobs: 1, page: 1, on: true }, ...[2, 3, 4, 5].map((s) => ({ s, blobs: 1, page: 2, on: true }))], inks: a.marks.length });
}, T);

/**
 * T1's paragraphs, the page cutting the second under Line k (t0's). Strokes level on Line 5, on
 * Line k-3 and Line k+3 (anchored), on Line k+3 with an anchor that fails a guard, and on Line k+5 with no anchor. Arm "iframe":
 * a 120 px web embed (an iframe, which app.css hides at print) as the second paragraph's last row, after Line 70, so no row above
 * it moves when it hides. Control: the same note with no iframe.
 */
for (const arm of ["control", "iframe"] as const) itA(`a paragraph a page end cuts, ${arm === "iframe" ? "a web embed its last row" : "no web embed"}: every stroke prints once, on its row`, async () => {
	const t0 = await run(T0), k = await cutRow();
	const marks: Mark[] = [{ line: 5 }, { line: k - 3 }, { line: k + 3 }, { line: k + 3, anchor: "stale" }, { line: k + 5, anchor: "none" }];
	const a: Arm = arm === "iframe" ? { name: "we1", rows: 40, pic: { at: 40, h: [120], kind: "iframe" }, marks } : { name: "we0", rows: 40, marks };
	const u = await run(a);
	premises(u, a.name);
	const r = u.r, dx = dxOf(r);
	expect(Number.isFinite(dx), `premise ${a.name}: the Line 5 stroke is read`).toBe(true);
	const c = blobsOf(r, 0, dx)[0]!.cy - r.lines[5]!.base;
	const lines = [5, k - 3, k + 3, k + 3, k + 5];
	const got = lines.map((n, s) => {
		const b = blobsOf(r, s, dx), row = r.lines[n]!;
		return { s, n, blobs: b.length, page: b[0]?.page, on: b.length === 1 && Math.abs(b[0]!.cy - row.base - c) <= HALF_PT ? true : b.map((x) => rr(x.cy - row.base - c)) };
	});
	console.log("TALL EMBED", a.name, JSON.stringify({ k, pages: r.pages, print: u.print, got, inks: r.inks, rows: lines.map((n) => r.lines[n]) }));
	expect({ k: r.lines[k]!.page, next: r.lines[k + 1]!.page }, `premise ${a.name}: the page cuts under Line ${k}`).toEqual({ k: 1, next: 2 });
	expect({ lines: pageOf(r) }, `premise ${a.name}: its lines print on the pages of the note with no ink`).toEqual({ lines: pageOf(t0.r) });
	expect.soft({ got, inks: r.inks.length }, `${a.name}: ${JSON.stringify(r.inks)}`)
		.toEqual({ got: lines.map((n, s) => ({ s, n, blobs: 1, page: r.lines[n]!.page, on: true })), inks: marks.length });
}, T);

/**
 * A 120 px web embed after the second paragraph's 5th line (Line 35), hidden at print, so the rows under it print higher in their
 * block than the screen call held them; the page cuts the paragraph under Line k (the same note's with no ink). Strokes level on
 * Line 5; on Line k-3 with an anchor that fails a guard and on Line k-2 with no anchor (under the embed, page 1); on Line k+3
 * anchored and with an anchor that fails a guard, and on Line k+5 with no anchor (page 2); across the embed's middle.
 */
itA("a web embed inside a paragraph a page end cuts, hidden at print: every stroke under it prints once, on its row", async () => {
	const pic = { at: 5, h: [120], kind: "iframe" as const };
	const none = await run({ name: "wm0", rows: 40, pic, marks: [] });
	const k = lastOnPage(none.r)[0]!;
	const marks: Mark[] = [{ line: 5 }, { line: k - 3, anchor: "stale" }, { line: k - 2, anchor: "none" }, { line: k + 3 }, { line: k + 3, anchor: "stale" }, { line: k + 5, anchor: "none" }, { pic: 0 }];
	const a: Arm = { name: "wm1", rows: 40, pic, marks };
	const u = await run(a);
	premises(u, a.name);
	const r = u.r, dx = dxOf(r), d = u.mounted.drawn;
	expect(Number.isFinite(dx), `premise ${a.name}: the Line 5 stroke is read`).toBe(true);
	const c = blobsOf(r, 0, dx)[0]!.cy - r.lines[5]!.base;
	const lines = [5, k - 3, k - 2, k + 3, k + 3, k + 5];
	const got = lines.map((n, s) => {
		const b = blobsOf(r, s, dx), row = r.lines[n]!;
		return { s, n, blobs: b.length, page: b[0]?.page, on: b.length === 1 && Math.abs(b[0]!.cy - row.base - c) <= HALF_PT ? true : b.map((x) => rr(x.cy - row.base - c)) };
	});
	// How far the hidden embed moved the rows under it up: the screen call's Line 5 to Line k-3, less the print's.
	const mid = (s: number) => (d[s]!.top + d[s]!.bottom) / 2;
	const up = rr(mid(1) - mid(0) - (r.lines[k - 3]!.base - r.lines[5]!.base));
	// The stroke on the embed: once, as far under the Line 5 stroke as the screen call drew it.
	const first = blobsOf(r, 0, dx)[0]!, on = blobsOf(r, 6, dx), drawn = rr(mid(6) - mid(0));
	const embed = { blobs: on.length, page: on[0]?.page, on: on.length === 1 && Math.abs(on[0]!.cy - first.cy - drawn) <= HALF_PT ? true : { at: on.map((x) => rr(x.cy - first.cy)), drawn } };
	console.log("TALL EMBED", a.name, JSON.stringify({ k, up, pages: r.pages, print: u.print, got, embed, drawn: d, inks: r.inks, rows: lines.map((n) => r.lines[n]) }));
	expect({ under: k - 3 > 36, k: r.lines[k]!.page, next: r.lines[k + 1]!.page, up: up >= 60 },
		`premise ${a.name}: the page cuts under Line ${k}, below the embed's row, and the rows under the embed print ${up} px higher than the screen call held them`)
		.toEqual({ under: true, k: 1, next: 2, up: true });
	expect({ lines: pageOf(r) }, `premise ${a.name}: its lines print on the pages of the note with no ink`).toEqual({ lines: pageOf(none.r) });
	expect({ got, embed, inks: r.inks.length }, `${a.name}: ${JSON.stringify(r.inks)}`)
		.toEqual({ got: lines.map((n, s) => ({ s, n, blobs: 1, page: r.lines[n]!.page, on: true })), embed: { blobs: 1, page: 1, on: true }, inks: marks.length });
}, T);
