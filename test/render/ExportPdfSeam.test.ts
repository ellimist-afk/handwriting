import { afterAll, beforeAll, expect, it } from "vitest";
import { build, type Plugin } from "esbuild";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";

declare module "node:fs" { export function readFileSync(path: string): Uint8Array; }
declare const process: { env: Record<string, string | undefined> };
type Bytes = Awaited<ReturnType<Page["pdf"]>>;
const utf8 = (b: Uint8Array) => new TextDecoder("utf-8").decode(b);

const ASAR = process.env.HW_OBSIDIAN_ASAR ?? "";
const HAVE_ASAR = ASAR !== "" && existsSync(ASAR);
const OUT = process.env.HW_SEAM_OUT ?? "";
const LINES = process.env.HW_SEAM_LINES ?? "";
if (!HAVE_ASAR) console.log("EXPORT-PDF-SEAM SKIP: HW_OBSIDIAN_ASAR is unset or missing; every cell in this file is skipped");
if (LINES) console.log("EXPORT-PDF-SEAM: EmbedInkLines.ts bundled from", LINES);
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
import { attachEmbedInkOnceReady, initEmbedInkAttachments, initEmbedInkColumnWidth, initEmbedInkRefresh, teardownEmbedInk } from "../../src/inline/EmbedInk";
import { initEmbedInkPrintCanvas, initEmbedInkPrintPaper } from "../../src/inline/EmbedInkPrint";
import { targetAt } from "../../src/inline/InkAttachments";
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
	const width = 3, pad = 4 + width / 2;
	const points = pts.map(([x, y], j) => ({ x, y, pressure: 0.5, t: j * 9 }));
	const xs = points.map(p => p.x), ys = points.map(p => p.y);
	const s = { id, tool: "pen", color: "#ff00ff", width, createdAt: 0, points,
		bbox: { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad, width: Math.max(...xs) - Math.min(...xs) + 2 * pad, height: Math.max(...ys) - Math.min(...ys) + 2 * pad } };
	if (o.anchor) s.lineAnchor = { ...o.anchor, y: s.bbox.y };
	return s;
}
const level = (id, x0, y, o) => stroke(id, Array.from({ length: 9 }, (_, j) => [x0 + 36 * j / 8, y]), o);
const stem = (id, x, y0, o) => stroke(id, Array.from({ length: 9 }, (_, j) => [x, y0 + 12 * j / 8]), o);

let cur = null;
window.seamDesk = async (o) => {
	teardownEmbedInk();
	document.body.replaceChildren();
	document.body.className = "theme-light";
	document.body.style.setProperty("--font-text-size", o.fontPx + "px");
	Platform.isMobileApp = false;
	Platform.isMobile = false;
	initEmbedInkColumnWidth(() => o.column);
	initEmbedInkPrintPaper(() => o.settings);
	initEmbedInkPrintCanvas(o.canvas ? () => true : null);
	let live = [];
	const provide = () => live;
	initEmbedInkRefresh(() => live);
	const div = document.body.appendChild(document.createElement("div"));
	div.className = "print";
	const root = div.appendChild(document.createElement("div"));
	root.className = "markdown-preview-view markdown-rendered show-properties";
	root.appendChild(document.createElement("h1")).textContent = o.title;
	const own = [];
	if (o.fmLines > 0) {
		const fm = root.appendChild(document.createElement("div"));
		fm.className = "mod-frontmatter mod-ui";
		const pre = fm.appendChild(document.createElement("pre"));
		pre.className = "frontmatter language-yaml";
		pre.appendChild(document.createElement("code")).textContent = o.source.slice(1, o.fmLines - 1).join("\\n");
		pre.style.display = "none";
		own.push([fm, 0, o.fmLines - 1]);
	}
	for (const sec of o.sections) {
		const d = root.appendChild(document.createElement("div"));
		const p = d.appendChild(document.createElement("p"));
		o.source.slice(sec.start, sec.end + 1).forEach((t, j) => { if (j) p.appendChild(document.createElement("br")); p.append(t); });
		own.push([d, sec.start, sec.end]);
	}
	await frame();
	const lh = parseFloat(getComputedStyle(root.querySelector("p")).lineHeight);
	const editorTop = L => (L - 4) * lh;
	const anchor = L => {
		const n = L - o.shift;
		return { line: n, top: editorTop(L), key: lineKey(o.source[n - 1]), width: o.column, fontPx: o.fontPx, above: aboveOf(newAboveRun(), n, j => lineKey(o.source[j - 1])) };
	};
	const x = k => o.x0 + o.step * k;
	const strokes = [
		level("lead", x(0), editorTop(6) + lh / 2, { anchor: anchor(6) }),
		level("check", x(1), editorTop(34) + lh / 2, { anchor: anchor(34) }),
		level("last", x(2), editorTop(48) + lh / 2, { anchor: anchor(48) }),
		level("under", x(3), editorTop(49) + 4 + 5.5, {}),
		level("body", x(4), editorTop(31) + lh / 2, {}),
		...Array.from({ length: 5 }, (_, k) => stem("s" + k, x(5 + k) + 18, editorTop(35) - 2, { anchor: anchor(34) })),
		level("w0", x(10), editorTop(35) + lh / 2, { anchor: anchor(35) }),
		level("w1", x(11), editorTop(35) + lh / 2, { anchor: anchor(35) }),
		stem("sref", x(12) + 18, editorTop(6) + 8, { anchor: anchor(6) }),
	];
	live = strokes;
	const text = o.source.join("\\n");
	const relaxed = 36 - o.shift - 1, from = o.source.slice(0, relaxed).reduce((n, l) => n + l.length + 1, 0);
	const word = strokes.slice(5, 12).map(s => s.id);
	const records = [{ v: 1, id: "att-seam", strokeIds: word, target: targetAt(text, from, from + o.source[relaxed].length, "paragraph"),
		ref: { x: 0, y: editorTop(36) }, layout: { width: o.column, font: o.fontPx }, probe: { id: word[0], x: strokes[5].points[0].x, y: strokes[5].points[0].y } }];
	initEmbedInkAttachments(p => (p === o.path ? records : []));
	for (const [el, lineStart, lineEnd] of own) attachEmbedInkOnceReady(el, root, o.path, provide, undefined, false, {
		section: () => ({ text, lineStart, lineEnd }), cached: () => null });
	await frame(); await frame();
	window.dispatchEvent(new Event("beforeprint"));
	await frame(); await frame();
	cur = { div, root };
	return { lh, drawn: strokes.map(s => ({ id: s.id, y: s.bbox.y })) };
};
window.seamFrames = async () => { await frame(); await frame(); };
window.seamPrintRead = () => {
	const { root } = cur;
	const rt = root.getBoundingClientRect();
	const pieces = [];
	for (const svg of root.querySelectorAll("svg")) {
		if (svg.classList.contains("svg-icon") || svg.getClientRects().length === 0) continue;
		const b = svg.getBoundingClientRect();
		for (const p of svg.querySelectorAll("path")) {
			if (p.closest("svg") !== svg) continue;
			const r = p.getBoundingClientRect();
			const top = Math.max(r.top, b.top), bottom = Math.min(r.bottom, b.bottom), left = Math.max(r.left, b.left), right = Math.min(r.right, b.right);
			if (bottom - top < 0.5 || right - left < 0.5) continue;
			pieces.push({ strip: svg.classList.contains("handwriting-embed-ink-strip"), cx: r2((left + right) / 2 - rt.left), top: r2(top - rt.top),
				h: r2(bottom - top), whole: Math.abs(top - r.top) < 0.01 && Math.abs(bottom - r.bottom) < 0.01 });
		}
	}
	return { media: matchMedia("print").matches, pieces, strips: root.querySelectorAll("svg.handwriting-embed-ink-strip").length, zoom: root.style.zoom, rootH: root.offsetHeight };
};
window.seamEnd = async () => {
	window.dispatchEvent(new Event("afterprint"));
	await frame();
	teardownEmbedInk();
	document.body.replaceChildren();
	cur = null;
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
	const out = { pages: doc.numPages, pageH: 0, inks: [] };
	const R = 4;
	for (let p = 1; p <= doc.numPages; p++) {
		const page = await doc.getPage(p);
		const view = page.view;
		const W = (view[2] - view[0]) / 0.75, H = (view[3] - view[1]) / 0.75;
		out.pageH = H;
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
			if (count >= 8) out.inks.push({ page: p, x0: r2(x0 / R), y0: r2(y0 / R), w: r2((x1 + 1 - x0) / R), h: r2((y1 + 1 - y0) / R), cx: r2((x0 + x1 + 1) / 2 / R), count });
		}
	}
	await doc.destroy();
	return out;
};
window.ready = true;
`;

const SETTINGS = { includeName: true, pageSize: "Letter", landscape: false, margin: "2", downscalePercent: 100 };
const MARGIN_CSS = 0.16 * 96;
const pdfOptions = { format: "Letter", landscape: false, margin: { top: "0.16in", right: "0.16in", bottom: "0.16in", left: "0.16in" }, printBackground: true, scale: 1 };

const NOTE = [
	"---", "handwriting-page-id: 6a670000-0000-4000-8000-0000000000f2", "---",
	...Array.from({ length: 24 }, () => ""),
	"Phosphofructokinase (PFK-1) is a key enzyme in glycolysis",
	"Tense - typically means that enzyme activity is reduced",
	"", "", "", "",
	"check units first",
	"",
	"Relaxed - high affinity at enzyme-substrate reaction sites for substrates to bind",
	...Array.from({ length: 12 }, () => ""),
];
const SECTIONS = [{ start: 27, end: 28 }, { start: 33, end: 33 }, { start: 35, end: 35 }];
const FM = 3;
const IDS = ["lead", "check", "last", "under", "body", "s0", "s1", "s2", "s3", "s4", "w0", "w1", "sref"] as const;
const WORD = ["s0", "s1", "s2", "s3", "s4", "w0", "w1"] as const;
const UPRIGHT: ReadonlySet<string> = new Set(["s0", "s1", "s2", "s3", "s4", "sref"]);
const STEP = 50;

interface Arm { name: string; fontPx: number; canvas?: boolean; x0: number; noFm?: boolean }
const ARMS: Arm[] = [
	{ name: "FN", fontPx: 16, x0: 10 },
	{ name: "FS", fontPx: 12, x0: 10 },
	{ name: "CV", fontPx: 16, canvas: true, x0: 1105 },
	{ name: "NF", fontPx: 16, x0: 10, noFm: true },
	{ name: "NFC", fontPx: 16, canvas: true, x0: 1105, noFm: true },
];

function noteOf(a: Arm) {
	const shift = a.noFm ? FM : 0;
	return { source: NOTE.slice(shift), sections: SECTIONS.map(s => ({ start: s.start - shift, end: s.end - shift })), fmLines: a.noFm ? 0 : FM, shift };
}

interface Piece { strip: boolean; cx: number; top: number; h: number; whole: boolean }
interface Ink { page: number; x0: number; y0: number; w: number; h: number; cx: number; count: number }
interface PdfRead { pages: number; pageH: number; inks: Ink[] }
type W = Window & { seamDesk(o: unknown): Promise<{ lh: number; drawn: Array<{ id: string; y: number }> }>; seamFrames(): Promise<void>; seamPrintRead(): { media: boolean; pieces: Piece[]; strips: number; zoom: string; rootH: number }; seamEnd(): Promise<void>; readInk(u: string): Promise<PdfRead> };

let browser: Browser;
let page: Page;
let reader: Page;
const pdfs = new Map<string, Bytes>();
let seq = 0;
const errors: string[] = [];

beforeAll(async () => {
	if (!HAVE_ASAR) return;
	if (OUT) mkdirSync(OUT, { recursive: true });
	const asar = readFileSync(ASAR);
	const appCss = utf8(asarFile(asar, "app.css"));
	const stylesCss = readFileSync(fileURLToPath(new URL("../../styles.css", import.meta.url)), "utf8");
	const inline = fileURLToPath(new URL("../../src/inline/", import.meta.url));
	const swap: Plugin[] = LINES ? [{ name: "seam-lines", setup(b) {
		b.onLoad({ filter: /[\\/]src[\\/]inline[\\/]EmbedInkLines\.ts$/ }, () => ({ contents: utf8(readFileSync(LINES)), loader: "ts", resolveDir: inline }));
	} }] : [];
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "exportPdfSeamPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", plugins: swap,
		alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) } });
	browser = await chromium.launch({ headless: true });
	page = await browser.newPage({ viewport: { width: 785, height: 1025 } });
	page.on("pageerror", e => errors.push(`page: ${e.message}`));
	await page.setContent("<!doctype html><html><head></head><body></body></html>");
	await page.addStyleTag({ content: appCss });
	await page.addStyleTag({ content: stylesCss });
	await page.addScriptTag({ content: b.outputFiles[0]!.text });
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

function slots<X extends { cx: number }>(items: X[], gap: number): X[][] {
	const out: X[][] = [];
	for (const it of [...items].sort((p, q) => p.cx - q.cx)) {
		const g = out[out.length - 1];
		if (g && it.cx - g[g.length - 1]!.cx <= gap) g.push(it);
		else out.push([it]);
	}
	return out;
}

const r2 = (v: number) => Math.round(v * 100) / 100;

for (const a of ARMS) {
	itA(`seam arm ${a.name}: the row at the foot of the last line prints at one dy, no band`, async () => {
		const note = noteOf(a);
		const mounted = await page.evaluate((o) => (window as unknown as W).seamDesk(o), {
			path: "Kinetics.md", title: "Kinetics", ...note, column: 670, fontPx: a.fontPx, canvas: !!a.canvas, x0: a.x0, step: STEP, settings: SETTINGS });
		await page.emulateMedia({ media: "print" });
		await page.evaluate(() => (window as unknown as W).seamFrames());
		const during = await page.evaluate(() => (window as unknown as W).seamPrintRead());
		const pdf = await page.pdf(pdfOptions);
		await page.emulateMedia({ media: "screen" });
		await page.evaluate(() => (window as unknown as W).seamEnd());
		const path = `/pdf/${++seq}.pdf`;
		pdfs.set(path, pdf);
		if (OUT) writeFileSync(`${OUT}/${a.name}.pdf`, pdf);
		const r = await reader.evaluate((u) => (window as unknown as W).readInk(u), `http://reader.test${path}`);
		pdfs.delete(path);

		const drawn = Object.fromEntries(mounted.drawn.map(d => [d.id, d.y])) as Record<(typeof IDS)[number], number>;
		const n = IDS.length;
		const lay = slots(during.pieces, 20);
		const zoom = lay.length === n ? (lay[n - 1]![0]!.cx - lay[0]![0]!.cx) / ((n - 1) * STEP) : NaN;
		const movedBy = (top: (k: number) => number | null) => Object.fromEntries(IDS.map((id, k) => {
			const ref = IDS.indexOf(UPRIGHT.has(id) ? "sref" : "lead"), t = top(k), t0 = top(ref);
			return [id, t === null || t0 === null ? null : r2((t - t0) / zoom - (drawn[id] - drawn[IDS[ref]!]))];
		})) as Record<(typeof IDS)[number], number | null>;
		const moved = movedBy(k => (lay.length === n ? lay[k]![0]!.top : null));
		const content = r.pageH - 2 * MARGIN_CSS;
		const blobs = slots(r.inks, 20);
		const cont = (b: Ink) => (b.page - 1) * content + b.y0 - MARGIN_CSS;
		const printed = movedBy(k => (blobs.length === n && blobs[k]!.length === 1 ? cont(blobs[k]![0]!) : null));
		const rowGap = printed.under === null || printed.last === null ? null : r2(printed.under - printed.last + drawn.under - drawn.last);
		const drawnGap = drawn.under - drawn.last;
		const readout = JSON.stringify({ lh: mounted.lh, zoom: Math.round(zoom * 1000) / 1000, strips: during.strips, rootZoom: during.zoom, rootH: during.rootH, moved, printed,
			pieces: lay.map(g => g.map(p => [p.strip ? "strip" : "layer", p.cx, p.top, p.h, p.whole])), pages: r.pages, blobs: blobs.map(g => g.map(b => [b.page, b.cx, b.y0, b.w, b.h])), rowGap, drawnGap });
		console.log("SEAM ARM", a.name, readout);
		if (OUT) writeFileSync(`${OUT}/${a.name}.json`, readout + "\n");

		expect({ media: during.media, slots: lay.length, blobSlots: blobs.length }, `premise ${a.name}: print media, every stroke in the print layout and in the PDF`)
			.toEqual({ media: true, slots: n, blobSlots: n });
		expect({ pieces: lay.map(g => g.length), whole: lay.map(g => g.every(p => p.whole)), blobs: blobs.map(g => g.length) }, `${a.name}: each stroke shows once, whole, and prints as one blob`)
			.toEqual({ pieces: IDS.map(() => 1), whole: IDS.map(() => true), blobs: IDS.map(() => 1) });
		expect({ check: moved.check! < -8, last: moved.last! < -8 }, `premise ${a.name}: print folds the empty lines, so the text from line 34 down rises with its ink: ${JSON.stringify(moved)}`)
			.toEqual({ check: true, last: true });
		const px = (v: number) => Math.abs(v) * zoom;
		expect(px(moved.under! - moved.last!), `${a.name}: the row at the foot of line 48 prints at one dy: ${JSON.stringify(moved)}`).toBeLessThanOrEqual(1);
		expect(rowGap !== null && px(rowGap - drawnGap) <= 1.5, `${a.name}: no band opens across the row in the PDF: printed ${rowGap}, drawn ${drawnGap}`).toBe(true);
		if (!a.noFm) expect(px(moved.body!), `${a.name}: the stroke with no anchor on line 31 prints where it was drawn: ${JSON.stringify(moved)}`).toBeLessThanOrEqual(1);
		expect(moved.w0! < -8, `premise ${a.name}: the word's line 35 rises with "Relaxed": ${JSON.stringify(moved)}`).toBe(true);
		expect(WORD.map(id => px(moved[id]! - moved.w0!) <= 1), `${a.name}: the attached word prints at one dy: ${JSON.stringify(moved)}`).toEqual(WORD.map(() => true));
		expect(WORD.map(id => printed[id] !== null && px(printed[id]! - printed.w0!) <= 1.5), `${a.name}: on the paper, each stem at its drawn distance from the word on line 35: ${JSON.stringify(printed)}`)
			.toEqual(WORD.map(() => true));
		expect(errors, `page errors ${a.name}`).toEqual([]);
	}, T);
}
