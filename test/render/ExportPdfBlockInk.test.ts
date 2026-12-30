import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";

declare module "node:fs" { export function readFileSync(path: string): Uint8Array; }
declare const process: { env: Record<string, string | undefined> };
type Bytes = Awaited<ReturnType<Page["pdf"]>>;
const utf8 = (b: Uint8Array) => new TextDecoder("utf-8").decode(b);
const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));

const ASAR = process.env.HW_OBSIDIAN_ASAR ?? "";
const HAVE_ASAR = ASAR !== "" && existsSync(ASAR);
const OUT = process.env.HW_BI_OUT ?? "";
if (!HAVE_ASAR) console.log("EXPORT-PDF-BLOCK-INK SKIP: HW_OBSIDIAN_ASAR is unset or missing; the cells that print a PDF are skipped, the others run on a plain text column");
const itA = (HAVE_ASAR ? it : it.skip) as typeof it;
const PLAIN_CSS = "body{margin:0;background:white}.markdown-preview-view{font:var(--font-text-size,16px)/1.5 sans-serif;position:relative}.markdown-preview-view p{margin:1em 0}.markdown-preview-view h1,.markdown-preview-view h2{font-size:1.5em;line-height:1.2;margin:16px 0}.markdown-preview-view hr{border:0;border-top:2px solid #999;margin:32px 0}.markdown-preview-view .markdown-embed-content>.markdown-preview-view{padding:0 24px}";
const T = 240_000;
const MINIMAL_CSS = readFileSync(here("./fixtures/minimal-9.0.2-theme.css"), "utf8");
const FIXTURE = { page: readFileSync(here("./fixtures/ink-under-block-note.json"), "utf8"), block: readFileSync(here("./fixtures/ink-under-block-page.json"), "utf8") };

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
import { attachEmbedInkOnceReady, initEmbedInkAttachments, initEmbedInkColumnWidth, initEmbedInkFontRef, initEmbedInkLineSignature, initEmbedInkRefresh, teardownEmbedInk } from "../../src/inline/EmbedInk";
import { initEmbedInkPrintCanvas, initEmbedInkPrintPaper, setPrintPageSetting } from "../../src/inline/EmbedInkPrint";
import { aboveOf, lineKey, newAboveRun } from "../../src/inline/LineAnchor";
import { targetAt } from "../../src/inline/InkAttachments";
import { inlineInk, instances } from "../../src/inline/InkOverlayRegistry";
import { blockLayout } from "../../src/blocks/BlockEmbed";
import { newBlockPage } from "../../src/blocks/BlockMake";
import { registerPlacedBlockPictures } from "../../src/blocks/BlockPlaceRead";
import { blockPictureFrame } from "../../src/blocks/BlockSvgWriter";
import { computeBBox } from "../../src/ink/Stroke";
import { inkSvgBody } from "../../src/ink/SvgExport";
import { parsePage } from "../../src/model/PageData";
import { installObsidianDom } from "./obsidianDom";

installObsidianDom();
SVGElement.prototype.setCssStyles ??= HTMLElement.prototype.setCssStyles;
HTMLElement.prototype.setCssProps ??= function (o) { for (const [k, v] of Object.entries(o)) this.style.setProperty(k, v); };
window.createDiv ??= () => document.createElement("div");
const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const frames = async n => { for (let i = 0; i < n; i++) await frame(); };
const NOTE = "Rain.md";
let cur = null;

function sectionsIn(src) {
	const out = [];
	let i = 0;
	if (src[0] === "---") {
		let end = 1;
		while (src[end] !== "---") end++;
		out.push({ type: "yaml", lineStart: 0, lineEnd: end });
		i = end + 1;
	}
	for (; i < src.length; i++) {
		if (!src[i]) continue;
		const lineStart = i, type = src[i] === "---" ? "thematicBreak" : src[i].startsWith("#") ? "heading" : "paragraph";
		if (type === "paragraph") while (src[i + 1]) i++;
		out.push({ type, lineStart, lineEnd: i });
	}
	return out;
}
function elementOf(src, s) {
	const el = document.createElement(s.type === "thematicBreak" ? "hr" : s.type === "heading" ? "h2" : "p");
	if (s.type === "thematicBreak") return el;
	for (let i = s.lineStart; i <= s.lineEnd; i++) {
		if (i > s.lineStart) el.appendChild(document.createElement("br"));
		src[i].replace(/^#+ /, "").split("**").forEach((t, k) => { if (k % 2) el.appendChild(document.createElement("strong")).textContent = t; else if (t) el.append(t); });
	}
	return el;
}

function putBeside(o) {
	const box = document.body.createDiv({ cls: "bi-beside" }), words = ["Some words of a note.", "And some more of them."];
	box.style.cssText = "position: absolute; left: 0; top: 6000px; width: " + o.content + "px;";
	if (o.beside === "the note's editor") {
		let el = box.createDiv({ cls: "markdown-source-view mod-cm6 is-readable-line-width" });
		for (const cls of ["cm-editor", "cm-scroller", "cm-sizer", "cm-contentContainer", "cm-content"]) el = el.createDiv({ cls });
		el.style.cssText = "flex: none; width: " + o.content + "px; font-size: " + o.fontPx + "px;";
		for (const text of words) el.createDiv({ cls: "cm-line", text });
		instances.add({ showsPath: path => path === NOTE, view: { contentDOM: el } });
		return el;
	}
	const view = box.createDiv({ cls: "markdown-reading-view" }).createDiv({ cls: "markdown-preview-view markdown-rendered is-readable-line-width" });
	view.style.cssText = "height: auto; overflow: visible; padding: 0; scrollbar-gutter: auto;";
	const sizer = view.createDiv({ cls: "markdown-preview-sizer markdown-preview-section" });
	for (const text of words) {
		const section = sizer.createDiv();
		section.createEl("p", { text });
		attachEmbedInkOnceReady(section, sizer, o.beside === "the note's Reading view" ? NOTE : "Other.md", () => [], undefined, false, { section: () => null, cached: () => null });
	}
	return sizer;
}

window.biMount = async (o) => {
	teardownEmbedInk();
	instances.clear();
	document.body.replaceChildren();
	const phone = o.shape === "phone", printed = phone || o.shape === "print";
	document.body.className = (phone ? "is-mobile is-tablet " : "") + (o.dark ? "theme-dark" : "theme-light");
	document.getElementById("bi-theme").media = o.theme ? "all" : "not all";
	document.body.style.setProperty("--font-text-size", o.fontPx + "px");
	Platform.isMobileApp = Platform.isMobile = phone;
	initEmbedInkColumnWidth(() => (o.noColumn ? null : o.column));
	initEmbedInkFontRef(() => o.refPx);
	initEmbedInkLineSignature(null);
	initEmbedInkPrintPaper(() => o.settings);
	initEmbedInkPrintCanvas(null);
	setPrintPageSetting(() => (o.dark ? "dark" : "white"));
	const src = o.source, text = src.join("\\n"), flat = sectionsIn(src), drawn = flat.filter(s => s.type !== "yaml");
	const first = flat[0]?.type === "yaml" ? flat[0].lineEnd + 1 : 0;
	const lineStart = n => src.slice(0, n).reduce((t, l) => t + l.length + 1, 0);

	const side = o.beside ? putBeside(o) : null;
	const own = new Map(), blocksEl = [];
	let view, container;
	const put = (parent, s) => { const el = parent.appendChild(elementOf(src, s)); own.set(s.lineStart, el); return el; };
	if (printed) {
		const div = document.body.appendChild(document.createElement("div"));
		div.className = phone ? "print theme-light" : "print";
		if (phone) div.setAttribute("aria-hidden", "true");
		view = container = div.appendChild(document.createElement("div"));
		view.className = "markdown-preview-view markdown-rendered";
		if (o.settings.includeName) view.appendChild(document.createElement("h1")).textContent = "Rain";
		for (const s of drawn) blocksEl.push(s.type === "thematicBreak" ? put(view, s) : put(view.appendChild(document.createElement("div")), s).parentElement);
	} else if (o.shape === "embed") {
		const host = (o.exported ? document.body.createDiv({ cls: "print" }) : document.body).createDiv({ cls: "markdown-preview-view markdown-rendered" });
		if (!o.exported) host.style.width = o.width + "px";
		const content = (o.exported ? host.createDiv() : host).createDiv({ cls: "internal-embed markdown-embed inline-embed is-loaded" }).createDiv({ cls: "markdown-embed-content" });
		view = container = content.createDiv({ cls: "markdown-preview-view markdown-rendered" });
		for (const s of drawn) blocksEl.push(put(view, s));
	} else {
		const outer = o.shape === "hover"
			? document.body.createDiv({ cls: "popover hover-popover" }).createDiv({ cls: "markdown-embed is-loaded" }).createDiv({ cls: "markdown-embed-content" })
			: document.body.createDiv({ cls: "markdown-reading-view" });
		view = outer.createDiv({ cls: "markdown-preview-view markdown-rendered" + (o.readable ? " is-readable-line-width" : "") });
		outer.style.cssText = "position: relative; width: " + o.width + "px; height: auto; max-height: none; max-width: none; overflow: visible;";
		if (o.shape === "hover") for (const up of [outer.parentElement, outer.parentElement.parentElement]) up.style.cssText = "position: relative; width: auto; height: auto; max-height: none; max-width: none; overflow: visible;";
		view.style.cssText = "height: auto; overflow: visible;";
		container = view.createDiv({ cls: "markdown-preview-sizer markdown-preview-section" });
		container.createDiv({ cls: "markdown-preview-pusher" }).style.cssText = "width: 1px; height: 0.1px;";
		for (const s of drawn) {
			const section = container.createDiv();
			if (o.named) section.className = s.type === "heading" ? "el-h2" : s.type === "thematicBreak" ? "el-hr" : "el-p";
			blocksEl.push(put(section, s).parentElement);
		}
	}
	await frame();
	const p = [...own.values()].find(el => el.tagName === "P"), lh = parseFloat(getComputedStyle(p).lineHeight), fontPx = parseFloat(getComputedStyle(p).fontSize);
	const row = lh * o.refPx / fontPx;
	const base = {};
	for (const [line, el] of own) {
		if (el.tagName === "HR") continue;
		const probe = document.createElement("span");
		probe.style.cssText = "display: inline-block; width: 0; height: 0;";
		el.prepend(probe);
		base[line] = probe.getBoundingClientRect().bottom - el.getBoundingClientRect().top - parseFloat(getComputedStyle(el).paddingTop);
		probe.remove();
	}

	const pages = new Map(), pictures = new Map();
	let strokes = [], records = [];
	if (o.fixture) {
		const note = parsePage(o.fixture.page, "note").data, block = parsePage(o.fixture.block, "note.block1").data;
		strokes = note.strokes;
		records = note.attachments;
		pages.set("n.block1", block);
		const f = blockPictureFrame(block);
		pictures.set("n.block1", "<svg xmlns='http://www.w3.org/2000/svg' width='" + f.width + "' height='" + f.height + "' viewBox='0 0 " + f.width + " " + f.height + "'>" + inkSvgBody(block.strokes) + "</svg>");
	} else o.blocks.forEach((b, k) => {
		const id = "n.block" + (k + 1), page = newBlockPage(id, { width: o.column * o.refPx / o.fontPx, rowPx: row });
		page.blockBox.height = b.rows * row;
		if (b.wide) page.blockBox.width = b.wide;
		pages.set(id, page);
		const f = blockPictureFrame(page);
		pictures.set(id, "<svg xmlns='http://www.w3.org/2000/svg' width='" + f.width + "' height='" + f.height + "' viewBox='0 0 " + f.width + " " + f.height + "'><rect width='" + f.width + "' height='" + f.height + "' fill='#0000ff'/></svg>");
	});
	const heights = [...pages.values()].map(b => blockLayout(b.blockBox, o.column * o.refPx / o.fontPx, row, 1).cssHeight);
	const over = i => o.blocks.reduce((h, b, k) => h + (b.line <= i ? heights[k] : 0), 0);
	const top = i => (i - first) * row;
	for (const [k, s] of (o.ink ?? []).entries()) {
		const at = top(s.line) + over(s.line), moved = s.to === undefined ? 0 : s.moved ? over(s.to) : 0, y0 = at + s.dy * row - moved, len = s.len * row;
		const x = o.inkX + k * o.inkStep, corners = [[x - 6, y0], [x + 6, y0], [x - 6, y0 + len], [x + 6, y0 + len]];
		const points = corners.slice(1).flatMap((c, n) => Array.from({ length: n === 2 ? 9 : 8 }, (_, j) => ({ x: corners[n][0] + (c[0] - corners[n][0]) * j / 8, y: corners[n][1] + (c[1] - corners[n][1]) * j / 8, pressure: 0.5, t: (n * 8 + j) * 9 }))), bbox = computeBBox(points, 2);
		strokes.push({ id: s.id, tool: s.highlighter ? "highlighter" : "pen", color: "#ff00ff", width: 2, createdAt: k, points, bbox, lineAnchor: { line: s.line + 1, top: s.to === undefined ? top(s.line) : at - moved,
			y: bbox.y, key: lineKey(src[s.line]), width: o.content * o.refPx / o.fontPx, fontPx: o.refPx, above: aboveOf(newAboveRun(), s.line + 1, j => lineKey(src[j - 1])) } });
		if (s.to === undefined) continue;
		const from = lineStart(s.to);
		records.push({ v: 1, id: "att-" + s.id, strokeIds: [s.id], target: targetAt(text, from, from + src[s.to].length, "paragraph"), ref: { x: 0, y: top(s.to) + over(s.to) - moved },
			layout: { width: o.content * o.refPx / o.fontPx, font: o.refPx }, probe: { id: s.id, x: points[0].x, y: points[0].y }, shown: { dx: 0, dy: moved } });
	}
	initEmbedInkRefresh(() => strokes);
	initEmbedInkAttachments(() => records);
	inlineInk.blockPlaces = () => [];
	let post;
	registerPlacedBlockPictures({ registerMarkdownPostProcessor: f => (post = f), store: { latestUnlanded: id => pages.get(id) ?? null }, register: () => {}, registerEvent: () => {},
		blockPlaced: { read: () => { const places = o.blocks.map((b, k) => ({ pageId: "n.block" + (k + 1), from: lineStart(b.line) })); return { places: o.lowerFirst ? places.reverse() : places, twice: [], unplaced: [] }; }, watch: () => () => {}, ownPicture: async (_, id) => id },
		app: { workspace: { on: () => ({}), getLeavesOfType: () => [] }, vault: { on: () => ({}), getFileByPath: path => ({ path }), getResourcePath: f => "data:image/svg+xml," + encodeURIComponent(pictures.get(f.path)), cachedRead: async () => text },
			metadataCache: { getFileCache: () => ({ sections: flat.map(s => ({ type: s.type, position: { start: { line: s.lineStart }, end: { line: s.lineEnd } } })) }), getFirstLinkpathDest: () => null } } });

	const whole = printed || o.shape === "embed";
	const attach = () => {
		if (whole) return void attachEmbedInkOnceReady(view, view, NOTE, () => strokes, undefined, false, { section: () => null, cached: () => ({ sections: flat, text }) });
		drawn.forEach((s, k) => attachEmbedInkOnceReady(blocksEl[k], container, NOTE, () => strokes, undefined, o.shape === "hover", { section: () => ({ text, lineStart: s.lineStart, lineEnd: s.lineEnd }), cached: () => null }));
	};
	if (!printed) attach();
	if (whole) await post(view, { sourcePath: NOTE, containerEl: view, getSectionInfo: () => null });
	else for (const [k, s] of drawn.entries()) await post(blocksEl[k], { sourcePath: NOTE, containerEl: container, getSectionInfo: () => ({ text, lineStart: s.lineStart, lineEnd: s.lineEnd }) });
	await Promise.all([...document.querySelectorAll("img")].map(i => i.decode().catch(() => {})));
	if (printed) attach();
	await frames(4);
	for (const width of o.drag) {
		view.parentElement.style.width = width + "px";
		await frames(6);
	}
	cur = { o, view, own, strokes, blocksEl };
	const info = { lh, fontPx, row, first, heights, base, blocks: document.querySelectorAll(".handwriting-block-picture").length, strokes: strokes.length, beside: side && { content: side.clientWidth, line: side.firstElementChild.getBoundingClientRect().width } };
	if (phone) {
		const div = view.parentElement;
		div.style.zoom = String(o.settings.downscalePercent / 100);
		await frames(2);
		const s = document.documentElement.cloneNode(false), head = document.head.cloneNode(true), body = document.body.cloneNode(false);
		head.querySelectorAll("script").forEach(h => h.remove());
		body.classList.remove("theme-dark");
		body.classList.add("theme-light");
		body.appendChild(div.cloneNode(true));
		s.append(head, body);
		const html = "<!doctype html>" + s.outerHTML;
		teardownEmbedInk();
		document.body.replaceChildren();
		return { ...info, html };
	}
	if (o.shape === "print" || o.exported) {
		window.dispatchEvent(new Event("beforeprint"));
		await frames(2);
		if (o.twice) {
			window.dispatchEvent(new Event("beforeprint"));
			await frames(2);
		}
	}
	return info;
};
window.biFrames = () => frames(2);
window.biEnd = async () => {
	const { o, view } = cur;
	if (o.shape === "print" || o.exported) window.dispatchEvent(new Event("afterprint"));
	await frame();
	const left = o.shape === "print" ? { rooms: view.querySelectorAll(".handwriting-embed-ink-room").length, strips: view.querySelectorAll(".handwriting-embed-ink-strip").length } : null;
	teardownEmbedInk();
	instances.clear();
	const styled = [...view.querySelectorAll("p, h2, hr")].filter(e => e.style.marginTop || e.style.marginBottom).length;
	document.body.replaceChildren();
	return { left, styled };
};
window.biScreen = () => {
	const { o, view, own } = cur, rows = [], pics = [], inks = [], z = o.fontPx / o.refPx;
	const left = (o.shape === "embed" ? document.querySelector(".markdown-embed-content") : own.values().next().value).getBoundingClientRect().left;
	for (const [line, el] of own) { const r = el.getBoundingClientRect(), n = el.tagName === "HR" ? 0 : parseFloat(getComputedStyle(el).paddingTop); rows.push({ line, top: r.top + n, foot: r.bottom, lh: parseFloat(getComputedStyle(el).lineHeight), page: 1 }); }
	for (const h of document.querySelectorAll(".handwriting-block-picture")) { const r = h.getBoundingClientRect(); pics.push({ y0: r.top, y1: r.bottom, page: 1 }); }
	for (const c of document.querySelectorAll("canvas.handwriting-embed-ink")) {
		const r = c.getBoundingClientRect();
		if (!(r.width > 0) || !(c.width > 0)) continue;
		const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data, by = r.height / c.height, bx = r.width / c.width;
		o.ink.forEach((_, k) => {
			const cx = left + (o.inkX + k * o.inkStep) * z, from = Math.max(0, Math.round((cx - 9 * z - r.left) / bx)), to = Math.min(c.width, Math.round((cx + 9 * z - r.left) / bx));
			let last = null;
			for (let y = 0; y < c.height; y++) {
				let on = false;
				for (let x = from; x < to && !on; x++) { const i = 4 * (y * c.width + x); on = d[i + 3] > 100 && d[i] > 200 && d[i + 1] < 60 && d[i + 2] > 200; }
				if (!on) continue;
				const y0 = r.top + y * by;
				if (last && y0 - last.y1 < 1.5) last.y1 = y0 + by;
				else inks.push((last = { page: 1, cx, y0, y1: y0 + by }));
			}
		});
	}
	return { rows, pics, inks, left };
};
window.biPrint = () => {
	const { view, own } = cur, z = view.getBoundingClientRect().height / view.offsetHeight, inks = [];
	const rows = [...own].map(([line, el]) => ({ line, page: 1, top: el.getBoundingClientRect().top + (el.tagName === "HR" ? 0 : parseFloat(getComputedStyle(el).paddingTop)) * z }));
	const pics = [...view.querySelectorAll(".handwriting-block-picture")].map(h => { const r = h.getBoundingClientRect(); return { page: 1, y0: r.top, y1: r.bottom }; });
	for (const svg of document.querySelectorAll(".print svg")) {
		if (svg.getClientRects().length === 0 || getComputedStyle(svg).visibility === "hidden") continue;
		const box = svg.getBoundingClientRect();
		for (const path of svg.querySelectorAll("path")) {
			const r = path.getBoundingClientRect(), y0 = Math.max(r.top, box.top), y1 = Math.min(r.bottom, box.bottom);
			if (y1 - y0 > 0.2) inks.push({ page: 1, cx: (r.left + r.right) / 2, y0, y1 });
		}
	}
	inks.sort((a, b) => Math.round(a.cx - b.cx) || a.y0 - b.y0);
	const whole = [];
	for (const i of inks) {
		const last = whole[whole.length - 1];
		if (last && Math.abs(last.cx - i.cx) < 2 && Math.abs(last.y1 - i.y0) < 0.3) last.y1 = i.y1;
		else whole.push(i);
	}
	return { rows, pics, inks: whole, scale: z, left: own.values().next().value.getBoundingClientRect().left };
};
`;

const READER_JS = `
import * as pdfjs from "/pdf.min.mjs";
pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
const HUES = { ink: 300, picture: 240, red: 354 };
function classOf(r, g, b) {
	const mx = Math.max(r, g, b), mn = Math.min(r, g, b), c = mx - mn;
	if (c < 60) return 0;
	let h;
	if (mx === r) h = ((g - b) / c) % 6; else if (mx === g) h = (b - r) / c + 2; else h = (r - g) / c + 4;
	h *= 60; if (h < 0) h += 360;
	let k = 0;
	for (const hue of Object.values(HUES)) { k++; let d = Math.abs(h - hue); if (d > 180) d = 360 - d; if (d <= 24) return k; }
	return 0;
}
const r2 = v => Math.round(v * 100) / 100;
window.readPages = async (url, shots) => {
	const doc = await pdfjs.getDocument({ url }).promise, R = 4, names = Object.keys(HUES);
	const out = { pages: doc.numPages, texts: [], blobs: [], shots: [], sums: [] };
	for (let p = 1; p <= doc.numPages; p++) {
		const page = await doc.getPage(p), view = page.view, H = view[3] - view[1];
		for (const t of (await page.getTextContent()).items) if ((t.str ?? "").trim()) out.texts.push({ page: p, str: t.str, x: t.transform[4] / 0.75, base: (H - t.transform[5]) / 0.75, size: Math.hypot(t.transform[2], t.transform[3]) / 0.75 });
		const vp = page.getViewport({ scale: R / 0.75 }), canvas = document.createElement("canvas");
		const cw = canvas.width = Math.ceil(vp.width), ch = canvas.height = Math.ceil(vp.height);
		const g = canvas.getContext("2d", { willReadFrequently: true });
		g.fillStyle = "#ffffff"; g.fillRect(0, 0, cw, ch);
		await page.render({ canvasContext: g, viewport: vp }).promise;
		const d = g.getImageData(0, 0, cw, ch).data, n = cw * ch, cls = new Uint8Array(n), seen = new Uint8Array(n), stack = new Int32Array(n);
		let sum = 2166136261;
		for (let i = 0; i < 4 * n; i++) sum = Math.imul(sum ^ d[i], 16777619);
		out.sums.push(sum >>> 0);
		for (let i = 0; i < n; i++) cls[i] = classOf(d[4 * i], d[4 * i + 1], d[4 * i + 2]);
		for (let i = 0; i < n; i++) {
			if (!cls[i] || seen[i]) continue;
			let sp = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, count = 0, deep = 0;
			stack[sp++] = i; seen[i] = 1;
			while (sp) {
				const j = stack[--sp], x = j % cw, y = (j - x) / cw;
				count++;
				deep = Math.max(deep, Math.max(d[4 * j], d[4 * j + 1], d[4 * j + 2]) - Math.min(d[4 * j], d[4 * j + 1], d[4 * j + 2]));
				if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const xx = x + dx, yy = y + dy, jj = yy * cw + xx;
					if (xx < 0 || yy < 0 || xx >= cw || yy >= ch || seen[jj] || cls[jj] !== cls[i]) continue;
					seen[jj] = 1; stack[sp++] = jj;
				}
			}
			if (count >= 8) out.blobs.push({ page: p, kind: names[cls[i] - 1], x0: r2(x0 / R), y0: r2(y0 / R), x1: r2((x1 + 1) / R), y1: r2((y1 + 1) / R), deep });
		}
		if (shots) out.shots.push(canvas.toDataURL("image/png"));
	}
	await doc.destroy();
	return out;
};
window.ready = true;
`;

type Shape = "print" | "layout" | "embed in a print" | "phone" | "reading" | "hover" | "embed";
interface Ink {
	id: string;
	line: number;
	dy: number;
	len: number;
	highlighter?: boolean;
	to?: number;
	moved?: boolean;
}
interface Case {
	shape: Shape;
	source: string[];
	blocks: { line: number; rows: number; wide?: number }[];
	ink?: Ink[];
	fixture?: typeof FIXTURE;
	theme?: boolean;
	dark?: boolean;
	fontPx?: number;
	refPx?: number;
	column?: number;
	content?: number;
	beside?: "the note's editor" | "the note's Reading view" | "another note's Reading view";
	noColumn?: boolean;
	named?: boolean;
	drag?: number[];
	width?: number;
	readable?: boolean;
	pageSize?: "Letter" | "A4";
	margin?: "0" | "1" | "2";
	percent?: number;
	twice?: boolean;
	lowerFirst?: boolean;
	inPdf?: boolean;
}
interface Info { lh: number; fontPx: number; row: number; first: number; heights: number[]; base: Record<string, number>; blocks: number; strokes: number; html?: string; beside: { content: number; line: number } | null }
interface Blob { page: number; kind: string; x0: number; y0: number; x1: number; y1: number; deep: number }
interface PdfRead { pages: number; texts: { page: number; str: string; x: number; base: number; size: number }[]; blobs: Blob[]; shots: string[]; sums: number[] }
interface Shown {
	scale: number;
	left: number;
	rows: { line: number; top: number; page: number; foot?: number; lh?: number }[];
	pics: { y0: number; y1: number; page: number }[];
	inks: { page: number; cx: number; y0: number; y1: number }[];
}
interface W extends Window {
	biMount(o: unknown): Promise<Info>;
	biFrames(): Promise<void>;
	biEnd(): Promise<{ left: { rooms: number; strips: number } | null; styled: number }>;
	biScreen(): Omit<Shown, "scale">;
	biPrint(): Shown;
	readPages(url: string, shots: boolean): Promise<PdfRead>;
	ready?: boolean;
}

const INK_X = 300, INK_STEP = 24;
const MARGIN_IN = { "0": 0.4, "1": 0, "2": 0.16 };
const optionsOf = (c: Case) => ({
	shape: c.shape === "layout" ? "print" : c.shape === "embed in a print" ? "embed" : c.shape, exported: c.shape === "embed in a print", source: c.source, blocks: c.blocks, ink: c.ink, fixture: c.fixture, theme: !!c.theme, dark: !!c.dark, fontPx: c.fontPx ?? 16, refPx: c.refPx ?? 16, column: c.column ?? 700, content: c.content ?? c.column ?? 700, beside: c.beside, noColumn: !!c.noColumn, named: !!c.named, drag: c.drag ?? [],
	width: c.width ?? 900, readable: !!c.readable, twice: !!c.twice, lowerFirst: !!c.lowerFirst, inkX: INK_X, inkStep: INK_STEP,
	settings: { includeName: true, pageSize: c.pageSize ?? "Letter", landscape: false, margin: c.margin ?? "0", downscalePercent: c.percent ?? 100 },
});

let browser: Browser;
let page: Page;
let reader: Page;
let appCss = "", stylesCss = "", pageJs = "";
let seq = 0;
const pdfs = new Map<string, Bytes>();
const errors: string[] = [];

async function openPage(name: string): Promise<Page> {
	const p = await browser.newPage({ viewport: { width: 1200, height: 1025 } });
	p.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
	await p.setContent("<!doctype html><html><head></head><body></body></html>");
	await p.addStyleTag({ content: appCss });
	await p.addStyleTag({ content: stylesCss });
	const tag = await p.addStyleTag({ content: MINIMAL_CSS });
	await tag.evaluate((el) => { const s = el as HTMLStyleElement; s.id = "bi-theme"; s.media = "not all"; });
	await p.addStyleTag({ content: "@media print{.bi-beside{display:none !important}}" });
	await p.addScriptTag({ content: pageJs });
	return p;
}

beforeAll(async () => {
	if (OUT) mkdirSync(OUT, { recursive: true });
	const asar = HAVE_ASAR ? readFileSync(ASAR) : null;
	appCss = asar ? utf8(asarFile(asar, "app.css")) : PLAIN_CSS;
	stylesCss = readFileSync(here("../../styles.css"), "utf8");
	const b = await build({ stdin: { contents: PAGE, resolveDir: here("."), loader: "js", sourcefile: "exportPdfBlockInkPage.js" }, bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", alias: { obsidian: here("../obsidian-stub.ts") } });
	pageJs = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
	page = await openPage("page");
	if (!asar) return;
	const files: Record<string, { contentType: string; body: string | Bytes }> = {
		"/pdf.min.mjs": { contentType: "text/javascript", body: utf8(asarFile(asar, "lib/pdfjs/pdf.min.mjs")) },
		"/pdf.worker.min.mjs": { contentType: "text/javascript", body: utf8(asarFile(asar, "lib/pdfjs/pdf.worker.min.mjs")) },
		"/reader.html": { contentType: "text/html", body: `<!doctype html><html><body><script>window.activeWindow=window;window.activeDocument=document;</script><script type="module">${READER_JS}</script></body></html>` },
	};
	reader = await browser.newPage();
	reader.on("pageerror", (e) => errors.push(`reader: ${e.message}`));
	await reader.route("http://reader.test/**", (route) => {
		const path = new URL(route.request().url()).pathname, pdf = pdfs.get(path);
		const f = files[path] ?? (pdf ? { contentType: "application/pdf", body: pdf } : undefined);
		return f ? route.fulfill({ status: 200, contentType: f.contentType, body: f.body }) : route.fulfill({ status: 404 });
	});
	await reader.goto("http://reader.test/reader.html");
	await reader.waitForFunction(() => (window as unknown as W).ready === true);
}, T);
afterAll(async () => { await browser?.close(); });

const pdfOptions = (c: Case) => {
	const m = `${MARGIN_IN[c.margin ?? "0"]}in`;
	return { format: c.pageSize ?? "Letter", landscape: false, margin: { top: m, right: m, bottom: m, left: m }, printBackground: true, scale: c.shape === "phone" ? 1 : (c.percent ?? 100) / 100 };
};

async function printed(c: Case): Promise<{ info: Info; pdf: Bytes; end: { left: { rooms: number; strips: number } | null; styled: number } | null }> {
	const p = c.shape === "phone" || c.inPdf ? await openPage(c.shape) : page;
	try {
		const info = await p.evaluate((o) => (window as unknown as W).biMount(o), optionsOf(c));
		if (c.shape === "phone") {
			const ctx = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 785, height: 1025 } });
			try {
				const shown = await ctx.newPage();
				await shown.setContent(info.html!);
				await shown.emulateMedia({ media: "print" });
				return { info, pdf: await shown.pdf(pdfOptions(c)), end: null };
			} finally {
				await ctx.close();
			}
		}
		if (!c.inPdf) {
			await p.emulateMedia({ media: "print" });
			await p.evaluate(() => (window as unknown as W).biFrames());
		}
		const pdf = await p.pdf(pdfOptions(c));
		if (!c.inPdf) await p.emulateMedia({ media: "screen" });
		return { info, pdf, end: await p.evaluate(() => (window as unknown as W).biEnd()) };
	} finally {
		if (p !== page) await p.close();
	}
}

async function readPdf(name: string, pdf: Bytes): Promise<PdfRead> {
	const path = `/pdf/${++seq}.pdf`, file = `${OUT}/${String(seq).padStart(3, "0")}-${name.replace(/[^A-Za-z0-9]+/g, "-").slice(0, 80)}`;
	pdfs.set(path, pdf);
	const read = await reader.evaluate(([u, s]) => (window as unknown as W).readPages(u, s), [`http://reader.test${path}`, OUT !== ""] as const);
	pdfs.delete(path);
	if (OUT) {
		writeFileSync(`${file}.pdf`, pdf);
		read.shots.forEach((s, k) => writeFileSync(`${file}-p${k + 1}.png`, Uint8Array.from(atob(s.slice(s.indexOf(",") + 1)), (ch) => ch.charCodeAt(0))));
	}
	return read;
}

function shownIn(c: Case, info: Info, read: PdfRead): Shown {
	const rows: Shown["rows"] = [];
	let scale = 0, left = 0;
	for (const line of Object.keys(info.base).map(Number)) {
		const words = c.source[line]!.replace(/^#+ /, "").split("**").filter((t) => t)[0]!.slice(0, 12), at = read.texts.find((t) => t.str.startsWith(words));
		if (!at) continue;
		if (!c.source[line]!.startsWith("#")) scale = at.size / info.fontPx;
		if (rows.length === 0) left = at.x;
		rows.push({ line, top: at.base, page: at.page });
	}
	for (const r of rows) r.top -= info.base[r.line]! * scale;
	return { scale, left, rows, pics: read.blobs.filter((b) => b.kind === "picture").sort((a, b) => a.page - b.page || a.y0 - b.y0), inks: read.blobs.filter((b) => b.kind === "ink").map((b) => ({ page: b.page, cx: (b.x0 + b.x1) / 2, y0: b.y0, y1: b.y1 })) };
}

const nearOf = (c: Case): number => (c.shape === "layout" || c.shape === "embed in a print" ? 1 : 1.6);

function pieces(all: Shown["inks"]): Shown["inks"] {
	const out: Shown["inks"] = [];
	for (const i of [...all].sort((a, b) => a.page - b.page || a.y0 - b.y0)) {
		const last = out[out.length - 1];
		if (last && last.page === i.page && i.y0 - last.y1 <= 0.6) last.y1 = Math.max(last.y1, i.y1);
		else out.push({ ...i });
	}
	return out;
}

function wrong(c: Case, info: Info, shown: Shown, near = nearOf(c)): string[] {
	const out: string[] = [], z = shown.scale, rowPx = info.lh * z, px = (v: number): string => v.toFixed(1);
	const texts = new Set(shown.rows.map((r) => r.line));
	c.ink!.forEach((s, k) => {
		const x = shown.left + ((INK_X + k * INK_STEP) * info.fontPx * z) / (c.refPx ?? 16);
		const mine = pieces(shown.inks.filter((i) => Math.abs(i.cx - x) < 5)), one = mine[0];
		if (mine.length !== 1 || !one) return void out.push(`${s.id}: ${mine.length} pieces (${mine.map((m) => `page ${m.page} ${px(m.y0)}-${px(m.y1)}`).join(", ")})`);
		const tall = one.y1 - one.y0, want = s.len * rowPx + (2 * info.fontPx * z) / (c.refPx ?? 16);
		if (Math.abs(tall - want) > near) out.push(`${s.id}: ${px(tall)} tall, not ${px(want)}`);
		const top = one.y0 + (info.fontPx * z) / (c.refPx ?? 16), places: [string, number, number][] = [];
		const at = c.blocks.findIndex((b, j) => b.line === s.line && s.dy < 0 && -s.dy * info.row <= info.heights[j]!);
		if (at >= 0) {
			const pic = shown.pics[at];
			if (pic?.page === one.page) places.push([`block ${at + 1}'s top`, pic.y0, (info.heights[at]! / info.row + s.dy) * rowPx]);
		} else {
			const under = [...texts].filter((t) => t >= s.line).sort((a, b) => a - b)[0], over = [...texts].filter((t) => t <= s.line).sort((a, b) => b - a)[0];
			const row = (line: number): number => shown.rows.find((r) => r.line === line && r.page === one.page)?.top ?? NaN;
			const pic = (j: number, edge: "y0" | "y1"): number => (shown.pics[j]?.page === one.page ? shown.pics[j][edge] : NaN);
			const above = c.blocks.flatMap((b, j) => (b.line <= s.line && b.line > (over ?? -1) ? [j] : [])).pop(), below = c.blocks.findIndex((b) => b.line > s.line && b.line <= (under ?? Infinity));
			if (under !== undefined && below < 0) places.push([`line ${under}`, row(under), (s.line - under + s.dy) * rowPx]);
			if (under !== s.line && (under ?? Infinity) - (over ?? -1) > 2) {
				if (below >= 0) places.push([`block ${below + 1}'s top`, pic(below, "y0"), (s.line - c.blocks[below]!.line + s.dy) * rowPx]);
				if (above !== undefined) places.push([`block ${above + 1}'s foot`, pic(above, "y1"), (s.line - c.blocks[above]!.line + s.dy) * rowPx]);
				else if (over !== undefined && !c.source[over]!.startsWith("#")) places.push([`line ${over}`, row(over), (s.line - over + s.dy) * rowPx]);
			}
		}
		const read = places.filter((p) => !Number.isNaN(p[1]));
		if (read.length === 0) out.push(`${s.id}: nothing on page ${one.page} to read it by`);
		for (const [name, from, want] of read) if (Math.abs(top - from - want) > near) out.push(`${s.id}: ${px(top - from)} under ${name}, not ${px(want)}`);
	});
	return out;
}

async function run(name: string, c: Case): Promise<{ info: Info; shown: Shown; read?: PdfRead }> {
	let out: { info: Info; shown: Shown; read?: PdfRead };
	if (c.shape === "print" || c.shape === "phone") {
		const { info, pdf, end } = await printed(c), read = await readPdf(name, pdf);
		if (end) expect(end, "after the print nothing of it is left").toEqual({ left: { rooms: 0, strips: 0 }, styled: 0 });
		out = { info, shown: shownIn(c, info, read), read };
	} else if (c.shape === "layout" || c.shape === "embed in a print") {
		const info = await page.evaluate((o) => (window as unknown as W).biMount(o), optionsOf(c));
		await page.emulateMedia({ media: "print" });
		await page.evaluate(() => (window as unknown as W).biFrames());
		const shown = await page.evaluate(() => (window as unknown as W).biPrint());
		await page.emulateMedia({ media: "screen" });
		expect(await page.evaluate(() => (window as unknown as W).biEnd()), "after the print nothing of it is left").toEqual({ left: c.shape === "layout" ? { rooms: 0, strips: 0 } : null, styled: 0 });
		out = { info, shown };
	} else {
		const info = await page.evaluate((o) => (window as unknown as W).biMount(o), optionsOf(c));
		const shown = { ...(await page.evaluate(() => (window as unknown as W).biScreen())), scale: 1 };
		if (OUT) writeFileSync(`${OUT}/${String(++seq).padStart(3, "0")}-${name.replace(/[^A-Za-z0-9]+/g, "-").slice(0, 80)}.png`, await page.screenshot({ fullPage: true }));
		expect((await page.evaluate(() => (window as unknown as W).biEnd())).styled, "after the plugin goes nothing of it is left").toBe(0);
		out = { info, shown };
	}
	expect(errors).toEqual([]);
	if (OUT) appendFileSync(`${OUT}/rows.jsonl`, `${JSON.stringify({ name, info: { ...out.info, html: undefined }, shown: out.shown, sums: out.read?.sums, wrong: c.ink ? wrong(c, out.info, out.shown) : undefined })}\n`);
	return out;
}

async function holds(name: string, c: Case): Promise<{ info: Info; shown: Shown; read?: PdfRead }> {
	const got = await run(name, c);
	expect([got.info.blocks, got.info.strokes], "premise: the blocks and the ink are in the view").toEqual([c.blocks.length, c.ink!.length]);
	expect(wrong(c, got.info, got.shown), name).toEqual([]);
	return got;
}

const SAVED_NOTE = [
	"---", "handwriting-page-id: 00000000-0000-4000-8000-0000000000a1", "---",
	"**Rain gauge.** Read the gauge each morning before breakfast, empty it, and write the height beside the date. After a **heavy night of rain** the gauge can be full, so read it twice. A dry week still gets a line, with a nought in it, so no day is missed.",
	"", "March was dry until the last week of the month.", "", "", "", "", "", "April brought rain on most days.", "",
	"The gauge stands on the low wall by the gate, away from the roof and the trees, and it was moved once in the spring, when the old wall was mended and painted.",
];
const SAVED: Case = { shape: "print", source: SAVED_NOTE, blocks: [{ line: 6, rows: 0 }], fixture: FIXTURE, theme: true, dark: true, fontPx: 10, refPx: 10, column: 1084, inPdf: true };

describe("a saved note: a line of ink under a block, attached to the paragraph under both", () => {
	function lineOfInk(info: Info, read: PdfRead, c: Case): { top: number; foot: number; low: number } {
		const shown = shownIn(c, info, read), under = shown.rows.find((r) => r.line === 11)!;
		const mine = read.blobs.filter((b) => b.kind === "red" && b.page === under.page && b.x1 < shown.left + 260 * shown.scale && b.y0 > under.top - 75 * shown.scale);
		return { top: Math.min(...mine.map((b) => b.y0)) - under.top, foot: Math.max(...mine.map((b) => b.y1)) - under.top, low: read.blobs.filter((b) => b.kind === "red" && b.y0 > under.top).length };
	}
	const TOP = -50.4, FOOT = -15.7;
	itA.each<[string, Partial<Case>]>([
		["Letter, the default margin", {}],
		["the print media set first", { inPdf: false }],
		["no margin", { margin: "1" }],
		["the minimal margin", { margin: "2" }],
		["A4", { pageSize: "A4" }],
		["60 percent", { percent: 60 }],
		["the stock theme", { theme: false }],
		["text at 12 against ink at 10", { fontPx: 12, column: 1084 }],
		["a phone's export", { shape: "phone", inPdf: false }],
	])("%s: it stands over the paragraph, whole", async (name, change) => {
		const c = { ...SAVED, ...change }, { info, shown, read } = await run(`saved note ${name}`, c), got = lineOfInk(info, read!, c), size = (info.fontPx / 10) * shown.scale;
		console.log("SAVED NOTE", name, JSON.stringify(got));
		expect(got.low, "ink under the paragraph's row").toBe(0);
		expect(Math.abs(got.top - TOP * size), `its top ${got.top.toFixed(1)}, not ${(TOP * size).toFixed(1)}`).toBeLessThan(2.5);
		expect(Math.abs(got.foot - FOOT * size), `its foot ${got.foot.toFixed(1)}, not ${(FOOT * size).toFixed(1)}`).toBeLessThan(2.5);
	}, T);
	it("in the print's layout: every stroke over the paragraph's row, to a px", async () => {
		const { info, shown } = await run("saved note layout", { ...SAVED, shape: "layout", theme: HAVE_ASAR, inPdf: false }), under = shown.rows.find((r) => r.line === 11)!, z = shown.scale;
		expect([info.strokes, shown.inks.length], "premise: each stroke is drawn once").toEqual([9, 9]);
		expect(Math.abs((Math.min(...shown.inks.map((i) => i.y0)) - under.top) / z - TOP)).toBeLessThan(1);
		expect(Math.abs((Math.max(...shown.inks.map((i) => i.y1)) - under.top) / z - FOOT)).toBeLessThan(1);
	}, T);
});

const note = (gap: number): string[] => ["Opening words of the note.", "", "First paragraph.", ...Array.from({ length: gap }, () => ""), "Second paragraph.", "", "Closing words of the note."];
const FIRST = 2;
function inkAround(gap: number, at: number): Ink[] {
	const second = FIRST + gap + 1, out: Ink[] = [{ id: "on-first", line: FIRST, dy: 0.2, len: 0.6 }];
	for (let i = FIRST + 1; i < second; i++) out.push({ id: `free-${i}`, line: i, dy: 0.2, len: 0.6 });
	if (at < second) out.push({ id: "attached-before-the-block", line: at, dy: 0.1, len: 1.4, to: second, moved: true }, { id: "attached-after", line: at, dy: 0.3, len: 1.2, to: second });
	out.push({ id: "over-the-block", line: at, dy: -3, len: 1.5 }, { id: "on-second", line: second, dy: 0.2, len: 0.6 }, { id: "on-second-attached", line: second, dy: 0.1, len: 0.8, to: second, moved: true });
	return out;
}
const PLACES: [string, number, number][] = [["right under the first paragraph", 5, 3], ["in the middle of the run", 5, 5], ["over the run's last line", 5, 7], ["right over the second paragraph", 5, 8], ["with one blank line under it", 2, 4]];
const SHAPES: Shape[] = ["print", "phone", "layout", "embed in a print", "reading", "hover", "embed"];
const itOf = (shape: Shape): typeof it => (shape === "print" || shape === "phone" ? itA : it);

describe.each(SHAPES)("%s", (shape) => {
	const itS = itOf(shape);
	itS.each(PLACES)("a block %s: the ink over it, on it and under it", async (where, gap, at) => {
		await holds(`${shape} block ${where}`, { shape, source: note(gap), blocks: [{ line: at, rows: 6 }], ink: inkAround(gap, at) });
	}, T);

	itS.each([["upper", false], ["lower", true]] as const)("two blocks in one run, the %s one put in first: lines over, between and under them", async (which, lowerFirst) => {
		const ink: Ink[] = [4, 6, 9].flatMap((line) => [{ id: `free-${line}`, line, dy: 0.2, len: 0.6 }, { id: `attached-${line}`, line, dy: 0.1, len: 0.8, to: 11, moved: line === 9 }]);
		await holds(`${shape} two blocks, ${which} first`, { shape, lowerFirst, source: note(8), blocks: [{ line: 5, rows: 4 }, { line: 8, rows: 7 }], ink: [...ink, { id: "on-one", line: 5, dy: -2, len: 1 }, { id: "on-two", line: 8, dy: -5, len: 2 }, { id: "on-second", line: 11, dy: 0.2, len: 0.6 }] });
	}, T);

	itS("two blocks one right over the other", async () => {
		await holds(`${shape} two blocks together`, { shape, source: note(5), blocks: [{ line: 5, rows: 4 }, { line: 5, rows: 5 }], ink: [{ id: "over", line: 3, dy: 0.2, len: 1.2 }, { id: "under", line: 6, dy: 0.2, len: 0.6 }, { id: "attached", line: 5, dy: 0.1, len: 1.4, to: 8, moved: true }, { id: "on-second", line: 8, dy: 0.2, len: 0.6 }] });
	}, T);

	itS("a block over the blank lines that start the note", async () => {
		const source = ["", "", "", "", "First paragraph.", "", "Second paragraph."];
		await holds(`${shape} note top`, { shape, source, blocks: [{ line: 1, rows: 5 }], ink: [{ id: "under", line: 2, dy: 0.2, len: 0.6 }, { id: "attached", line: 1, dy: 0.2, len: 1, to: 4, moved: true }, { id: "on-first", line: 4, dy: 0.2, len: 0.6 }, { id: "on-second", line: 6, dy: 0.2, len: 0.6 }] });
	}, T);

	itS("a block between a paragraph and a heading, and one under a heading", async () => {
		const source = ["Opening words of the note.", "", "", "", "## Heading here", "", "", "", "Second paragraph."];
		await holds(`${shape} headings`, { shape, source, blocks: [{ line: 1, rows: 4 }, { line: 6, rows: 4 }], ink: [{ id: "under-one", line: 1, dy: 0.2, len: 1, to: 4, moved: true }, { id: "free-under-one", line: 2, dy: 0.2, len: 0.6 }, { id: "under-two", line: 6, dy: 0.2, len: 1, to: 8, moved: true }, { id: "free-under-two", line: 6, dy: 0.3, len: 0.6 }, { id: "on-second", line: 8, dy: 0.2, len: 0.6 }] });
	}, T);
});

describe("a block made wider than the text, fitted to it in the editor: the ink right under it, and more rows under it than it lost", () => {
	const source = ["Opening words of the note.", "", ...Array.from({ length: 14 }, (_, k) => [`Filler ${String(k + 1).padStart(2, "0")} of the note.`, ""]).flat()];
	const ink: Ink[] = [2, 6, 18, 28].map((line) => ({ id: `on-${line}`, line, dy: 0.2, len: 0.6 }));
	const MINIMAL: Partial<Case> = { theme: true, readable: true, fontPx: 12, refPx: 10, column: 640, content: 1433 };
	const WIDE = [{ line: 2, rows: 22, wide: 1108.27 }];
	const BESIDE = ["the note's editor", "the note's Reading view", "another note's Reading view"] as const;
	const cells = SHAPES.flatMap((shape) => BESIDE.map((beside) => [shape, beside] as const));
	async function fitted(name: string, c: Case, rows: number): Promise<void> {
		const { info } = await holds(name, c);
		expect(info.heights[0]! / info.row, "premise: the block's rows in the editor").toBeCloseTo(rows, 3);
		if (c.beside) expect(info.beside, "premise: the view beside it").toEqual({ content: c.content ?? c.column, line: c.column });
	}
	itA.each(cells)("%s, Minimal, with %s on the screen", async (shape, beside) => {
		await fitted(`${shape} fitted, ${beside}`, { shape, source, ink, blocks: WIDE, beside, ...MINIMAL }, 11);
	}, T);
	itA.each(["print", "layout"] as const)("%s started from the note's Reading view, its editor hidden, Minimal", async (shape) => {
		await fitted(`${shape} from Reading view`, { shape, source, ink, blocks: WIDE, beside: "the note's Reading view", noColumn: true, ...MINIMAL }, 11);
	}, T);
	itA.each(cells)("control, %s, the stock theme, with %s on the screen", async (shape, beside) => {
		await fitted(`${shape} fitted stock, ${beside}`, { shape, source, ink, blocks: WIDE, beside, readable: true, fontPx: 12, refPx: 10, column: 700 }, 12);
	}, T);
	itA.each(cells)("control, %s, Minimal, a block as wide as the text, with %s on the screen", async (shape, beside) => {
		await fitted(`${shape} as wide as the text, ${beside}`, { shape, source, ink, blocks: [{ line: 2, rows: 9 }], beside, ...MINIMAL }, 9);
	}, T);
});

describe("a note's own Reading view, a block over the one blank line between two paragraphs: the ink on that line", () => {
	const TEXTS: [string, string, string][] = [["two paragraphs", "", ""], ["a paragraph and a heading", "", "## "], ["a heading and a paragraph", "## ", ""]];
	const ink: Ink[] = [{ id: "free", line: 3, dy: 0.2, len: 0.6 }, { id: "attached", line: 3, dy: 0.2, len: 0.6, to: 4 }, { id: "attached-before", line: 3, dy: 0.2, len: 0.6, to: 4, moved: true }, { id: "on-second", line: 4, dy: 0.2, len: 0.6 }, { id: "on-third", line: 6, dy: 0.2, len: 0.6 }];
	const cells = [false, true].flatMap((theme) => ([[16, 16], [20, 20], [20, 16], [12, 10]] as const).flatMap(([fontPx, refPx]) => [1, 2].flatMap((blocks) => TEXTS.map(([texts, over, under]) => [texts, theme ? "Minimal" : "the stock theme", fontPx, refPx, blocks, theme, over, under] as const))));
	itA.each(cells)("between %s, %s, text %i on %i, %i of them", async (texts, _name, fontPx, refPx, blocks, theme, over, under) => {
		const source = ["Opening words of the note.", "", `${over}First words here.`, "", `${under}Second words here.`, "", "Third words here.", ""];
		const c: Case = { shape: "reading", source, ink, blocks: Array.from({ length: blocks }, () => ({ line: 3, rows: 6 })), named: true, readable: true, theme, column: theme ? 640 : 700, fontPx, refPx };
		const at = (s: Shown, line: number): number => s.rows.find((r) => r.line === line)!.top;
		const bare = await run(`one blank line, no block, ${texts} ${theme} ${fontPx}`, { ...c, blocks: [], ink: [] }), { info, shown } = await run(`one blank line ${texts} ${theme} ${fontPx} on ${refPx}, ${blocks}`, c);
		expect([info.blocks, info.strokes], "premise: the blocks and the ink are in the view").toEqual([blocks, ink.length]);
		expect(wrong(c, info, shown).filter((w) => !under || !w.includes("under line 4")), "the ink on its words").toEqual([]);
		const above = shown.rows.find((r) => r.line === 2)!, bareAbove = bare.shown.rows.find((r) => r.line === 2)!;
		const row = shown.rows.find((r) => r.line === 4)!.lh!, gap = at(bare.shown, 4) - bareAbove.foot!, foot = shown.pics[blocks - 1]!.y1;
		const off = shown.inks.slice(0, 3).map((i) => i.y0 + fontPx / refPx - foot - 0.2 * info.lh);
		console.log("ONE BLANK LINE", texts, theme ? "Minimal" : "stock", fontPx, refPx, blocks, JSON.stringify({ gap: Math.round(gap), row, off: off.map((v) => Math.round(v * 10) / 10) }));
		expect(gap, "premise: the theme's gap").toBeGreaterThan(15);
		if (!over && !under) expect(gap, "premise: the theme's gap between paragraphs").toBeCloseTo(theme ? 28 : 16, 0);
		if (under) expect(gap, "premise: the theme's wider gap over a heading").toBeGreaterThan(theme ? 27 : 39);
		for (const v of off) expect(Math.abs(v + Math.max(0, row - gap)), `${v.toFixed(1)} from its place under the block, not ${Math.min(0, gap - row)}`).toBeLessThanOrEqual(1.6);
		expect(Math.abs(at(shown, 4) - at(bare.shown, 4) - info.heights.reduce((t, h) => t + h, 0) * (fontPx / refPx)), "the text goes down by the blocks").toBeLessThanOrEqual(1);
		expect(shown.pics[0]!.y0 - above.foot!, "the block is not over the text above it").toBeGreaterThanOrEqual(-0.5);
	}, T);
});

describe("a note's own Reading view whose pane is dragged narrow and wide again: the blank lines beside a block keep their room", () => {
	const cells = PLACES.flatMap(([where, gap, at]) => [false, true].flatMap((theme) => [[], [520, 900, 480, 900]].map((drag) => [where, theme ? "Minimal" : "the stock theme", drag.length ? "dragged" : "as it opened", gap, at, theme, drag] as const)));
	itA.each(cells)("a block %s, %s, %s", async (where, _name, how, gap, at, theme, drag) => {
		const c: Case = { shape: "reading", source: note(gap), blocks: [{ line: at, rows: 6 }], ink: inkAround(gap, at), readable: true, theme, column: theme ? 640 : 700, drag: [...drag] };
		const { info, shown } = await run(`reading ${how} ${where} ${theme}`, c);
		expect([info.blocks, info.strokes], "premise: the blocks and the ink are in the view").toEqual([1, c.ink!.length]);
		const one = theme && (at - FIRST === 2 || FIRST + gap + 1 - at === 1);
		expect(wrong(c, info, shown).filter((w) => !one || !/under block 1's (top|foot)/.test(w))).toEqual([]);
	}, T);
});

describe("export settings, theme and text size, with the ink over, on and under a block", () => {
	const cells: [string, Partial<Case>][] = [];
	for (const theme of [false, true]) for (const margin of ["0", "1", "2"] as const) for (const pageSize of ["Letter", "A4"] as const) for (const percent of [100, 60]) for (const [fontPx, refPx] of [[16, 16], [12, 10]] as const) {
		cells.push([`${theme ? "Minimal" : "stock"}, margin ${{ "0": "default", "1": "none", "2": "minimal" }[margin]}, ${pageSize}, ${percent} percent, text ${fontPx} on ${refPx}`, { theme, margin, pageSize, percent, fontPx, refPx }]);
	}
	itA.each(cells)("%s", async (name, change) => {
		await holds(`matrix ${name}`, { shape: "print", source: note(5), blocks: [{ line: 5, rows: 6 }], ink: inkAround(5, 5), ...change });
	}, T);
	itA.each(cells.filter((_, k) => k % 5 === 0))("a phone's: %s", async (name, change) => {
		await holds(`matrix phone ${name}`, { shape: "phone", source: note(5), blocks: [{ line: 5, rows: 6 }], ink: inkAround(5, 5), ...change });
	}, T);
	itA("the app asks for the print twice", async () => {
		await holds("print twice", { shape: "print", source: note(5), blocks: [{ line: 5, rows: 6 }], ink: inkAround(5, 5), twice: true });
	}, T);
	itA("the print media flips inside the print, in the app's order", async () => {
		await holds("print in the app's order", { shape: "print", source: note(5), blocks: [{ line: 5, rows: 6 }], ink: inkAround(5, 5), inPdf: true });
	}, T);
});

describe("a print's layout and the views on screen, by theme, Readable line length and text size", () => {
	const cells: [string, Partial<Case> & { shape: Shape }][] = [];
	for (const shape of ["layout", "reading", "hover", "embed"] as const) for (const theme of [false, true]) for (const readable of [false, true]) for (const [fontPx, refPx] of [[16, 16], [12, 10]] as const) {
		if (((shape === "embed" || shape === "layout") && readable) || (!HAVE_ASAR && (theme || readable))) continue;
		cells.push([`${shape}, ${theme ? "Minimal" : "stock"}, Readable line length ${readable ? "on" : "off"}, text ${fontPx} on ${refPx}`, { shape, theme, readable, fontPx, refPx }]);
	}
	it.each(cells)("%s", async (name, change) => {
		await holds(`screen ${name}`, { source: note(5), blocks: [{ line: 5, rows: 6 }], ink: inkAround(5, 5), ...change });
	}, T);
});

describe("a highlighter on the blank lines over and under a block, and on the words: printed once", () => {
	const ONCE = 0.35 * 255, TWICE = (1 - 0.65 * 0.65) * 255;
	const cells = (["print", "phone"] as const).flatMap((shape) => PLACES.map(([where, gap, at]) => [shape, where, gap, at] as const));
	itA.each(cells)("%s, a block %s", async (shape, where, gap, at) => {
		const second = FIRST + gap + 1, ink: Ink[] = Array.from({ length: gap + 2 }, (_, k) => ({ id: `on-${FIRST + k}`, line: FIRST + k, dy: 0.2, len: 0.6, highlighter: true }));
		const { read } = await holds(`${shape} once ${where}`, { shape, source: note(gap), blocks: [{ line: at, rows: 6 }], ink: [...ink, { id: "attached", line: at, dy: 0.2, len: 0.6, to: second, highlighter: true }] });
		const tones = read!.blobs.filter((b) => b.kind === "ink").map((b) => b.deep);
		expect(tones.length, "premise: every stroke is on the paper").toBeGreaterThanOrEqual(ink.length + 1);
		expect(tones.filter((t) => Math.abs(t - ONCE) > 6), `every stroke as dark as once, ${ONCE.toFixed(0)}, and not ${TWICE.toFixed(0)}`).toEqual([]);
	}, T);
});

describe("a page end", () => {
	const long = (before: number, gap: number): string[] => [...Array.from({ length: before }, (_, k) => [`Filler ${String(k + 1).padStart(2, "0")} of the note.`, ""]).flat(), ...note(gap).slice(2)];
	const shift = (ink: Ink[], by: number): Ink[] => ink.map((s) => ({ ...s, line: s.line + by, ...(s.to === undefined ? {} : { to: s.to + by }) }));
	const cells = (["print", "phone"] as const).flatMap((shape) => [12, 14, 16, 17, 18, 19, 20, 21, 22, 23].map((before) => [shape, before] as const));
	itA.each(cells)("%s, %i paragraphs over the block: every stroke whole, by the words on its page", async (shape, before) => {
		const by = 2 * before - 2, c: Case = { shape, source: long(before, 5), blocks: [{ line: 5 + by, rows: 8 }], ink: shift(inkAround(5, 5), by), inPdf: shape === "print" };
		const { info, shown } = await run(`${shape} page end ${before}`, c);
		expect(wrong(c, info, shown).filter((w) => !w.includes("nothing on page")), `${before}`).toEqual([]);
	}, T);
});

describe("control: a note with no block", () => {
	it.each(SHAPES.filter((s) => HAVE_ASAR || itOf(s) === it))("%s: the ink on its words and on the blank lines", async (shape) => {
		const ink = inkAround(5, 5).filter((s) => s.id !== "over-the-block" && !s.id.startsWith("attached-before"));
		const { read } = await holds(`${shape} no block`, { shape, source: note(5), blocks: [], ink });
		if (read) console.log("NO BLOCK", shape, JSON.stringify(read.sums));
	}, T);
});
