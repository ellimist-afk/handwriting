import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const T = 120_000;

const PAGE = `
import { Platform } from "obsidian";
import { attachEmbedInkOnceReady, initEmbedInkAttachments, initEmbedInkColumnWidth, initEmbedInkLineSignature, initEmbedInkRefresh, placeStrokes, teardownEmbedInk } from "../../src/inline/EmbedInk";
import { initEmbedInkPrintCanvas, initEmbedInkPrintPaper } from "../../src/inline/EmbedInkPrint";
import { embedInkResolveRoot } from "../../src/inline/EmbedInkRoot";
import { measureSpans } from "../../src/inline/EmbedInkMeasure";
import { lineTopIn } from "../../src/inline/EmbedInkLines";
import { lineKey } from "../../src/inline/LineAnchor";
import { provideImages } from "../../src/images/NoteImageExport";
import { installObsidianDom } from "./obsidianDom";

installObsidianDom();
const proto = HTMLElement.prototype;
proto.setCssStyles ??= function (s) { for (const k of Object.keys(s)) this.style[k] = s[k]; };
SVGElement.prototype.setCssStyles ??= proto.setCssStyles;
window.createDiv ??= () => document.createElement("div");
const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const r2 = v => Math.round(v * 100) / 100;

let cur = null;
const inkOn = (source, line, sig) => {
	const top = line * 24, y = top + 12, pad = 5.5;
	const points = Array.from({ length: 9 }, (_, j) => ({ x: 10 + 36 * j / 8, y, pressure: 0.5, t: j * 9 }));
	const bbox = { x: 10 - pad, y: y - pad, width: 36 + 2 * pad, height: 2 * pad };
	return { id: "ink" + line, tool: "pen", color: "#ff00ff", width: 3, createdAt: 0, points, bbox,
		lineAnchor: { line: line + 1, top, key: lineKey(source[line]), width: sig.width, fontPx: sig.fontPx, y: bbox.y } };
};
const lineBetween = (lo, hi) => {
	const view = document.body.appendChild(document.createElement("div"));
	view.className = "markdown-preview-view markdown-rendered";
	const span = view.appendChild(document.createElement("span"));
	span.style.whiteSpace = "nowrap";
	const words = "Rain fell most in the winter months, and the dry months were June and July, when the summer storms came short but heavy over the hills and the long valley floor below them".split(" ");
	let text = "";
	for (const w of words) {
		span.textContent = text ? text + " " + w : w;
		if (span.getBoundingClientRect().width > hi) break;
		text = span.textContent;
	}
	span.textContent = text;
	const width = span.getBoundingClientRect().width;
	view.remove();
	return width >= lo ? text : null;
};
window.runDesk = async (o) => {
	teardownEmbedInk();
	document.body.replaceChildren();
	document.body.className = "theme-light";
	Platform.isMobileApp = false;
	Platform.isMobile = false;
	initEmbedInkColumnWidth(() => o.column);
	initEmbedInkLineSignature(o.sig ? () => o.sig : null);
	initEmbedInkPrintPaper(() => o.settings);
	initEmbedInkPrintCanvas(null);
	initEmbedInkAttachments(() => []);
	provideImages({ images: () => o.pictures, byPath: new Map() }, {}, () => {});
	const source = o.wide ? o.source.map((l) => (l === "@wide" ? lineBetween(o.wide[0], o.wide[1]) ?? "" : l)) : o.source;
	const strokes = (o.ink ?? []).map((line) => inkOn(source, line, o.sig));
	initEmbedInkRefresh(() => strokes);
	const div = document.body.appendChild(document.createElement("div"));
	div.className = "print";
	if (o.paper) div.style.width = o.paper + "px";
	const root = div.appendChild(document.createElement("div"));
	root.className = "markdown-preview-view markdown-rendered";
	if (o.font) root.style.fontSize = o.font + "px";
	root.appendChild(document.createElement("h1")).textContent = o.title;
	const text = source.join("\\n");
	const own = [];
	for (const line of o.blocks) {
		const d = root.appendChild(document.createElement("div"));
		d.appendChild(document.createElement("p")).textContent = source[line];
		own.push([d, line]);
	}
	await frame();
	const before = own.map(([d]) => d.querySelector("p").getBoundingClientRect().height);
	for (const [el, line] of own) attachEmbedInkOnceReady(el, root, o.path, () => strokes, undefined, false, {
		section: () => ({ text, lineStart: line, lineEnd: line }), cached: () => null });
	await frame(); await frame();
	window.dispatchEvent(new Event("beforeprint"));
	await frame(); await frame();
	cur = { div, root, own, before, first: source[0] };
};
const sectionsOf = (blocks, text) => ({ section: () => null, cached: () => ({ sections: blocks.map(l => ({ type: "paragraph", lineStart: l, lineEnd: l })), text }) });
window.runEmbed = async (o) => {
	teardownEmbedInk();
	document.body.replaceChildren();
	document.body.className = "theme-light";
	Platform.isMobileApp = false;
	Platform.isMobile = false;
	initEmbedInkColumnWidth(() => o.column);
	initEmbedInkPrintCanvas(null);
	initEmbedInkRefresh(() => []);
	initEmbedInkAttachments(() => []);
	provideImages({ images: () => o.pictures, byPath: new Map() }, {}, () => {});
	const host = document.body.appendChild(document.createElement("div"));
	host.className = "markdown-preview-view markdown-rendered";
	host.appendChild(document.createElement("p")).textContent = o.host;
	const embed = host.appendChild(document.createElement("p")).appendChild(document.createElement("span"));
	embed.className = "internal-embed markdown-embed inline-embed is-loaded";
	const content = embed.appendChild(document.createElement("div"));
	content.className = "markdown-embed-content";
	const view = content.appendChild(document.createElement("div"));
	view.className = "markdown-preview-view markdown-rendered";
	view.style.position = "relative";
	const own = o.blocks.map(line => { const p = view.appendChild(document.createElement("p")); p.textContent = o.source[line]; return p; });
	await frame();
	const cs = getComputedStyle(view);
	const sig = { width: view.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), fontPx: parseFloat(cs.fontSize), charWidth: 8 };
	initEmbedInkLineSignature(() => sig);
	attachEmbedInkOnceReady(view, view, o.path, () => [], undefined, false, sectionsOf(o.blocks, o.source.join("\\n")));
	await frame(); await frame();
	const root = embedInkResolveRoot(view, view).root;
	const placed = root ? placeStrokes(root, [], undefined, 1, o.path) : null;
	const last = own[own.length - 1];
	const spans = root ? measureSpans(root) : null;
	const tops = spans ? spans.blocks.map(b => b.box()?.top ?? null) : [];
	const out = { root: root === content, picture: placed?.images?.find(i => i.id === o.pictures[0].id)?.y ?? null, last: tops[tops.length - 1] ?? null,
		probe: spans ? { tops, blank: spans.blankHeight?.(0, 1) ?? null, line4: lineTopIn(spans, 4), lines: spans.lines.length, sig } : null,
		gaps: own.slice(1).map((p, k) => r2(p.offsetTop - own[k].offsetTop - own[k].offsetHeight)) };
	initEmbedInkLineSignature(null);
	teardownEmbedInk();
	document.body.replaceChildren();
	return out;
};
window.runPhone = async (o) => {
	teardownEmbedInk();
	document.body.replaceChildren();
	document.body.className = "is-mobile is-phone theme-dark";
	Platform.isMobileApp = true;
	Platform.isMobile = true;
	initEmbedInkColumnWidth(() => o.column);
	initEmbedInkLineSignature(o.sig ? () => o.sig : null);
	initEmbedInkPrintPaper(() => o.settings);
	initEmbedInkPrintCanvas(null);
	initEmbedInkRefresh(() => []);
	initEmbedInkAttachments(() => []);
	provideImages({ images: () => o.pictures, byPath: new Map() }, {}, () => {});
	const div = document.body.appendChild(document.createElement("div"));
	div.className = "print theme-light";
	div.style.width = (o.own ?? o.column) + "px";
	const root = div.appendChild(document.createElement("div"));
	root.className = "markdown-preview-view markdown-rendered";
	root.appendChild(document.createElement("h1")).textContent = o.title;
	const own = [];
	for (const line of o.blocks) {
		const d = root.appendChild(document.createElement("div"));
		d.appendChild(document.createElement("p")).textContent = o.source[line];
		own.push([d, line]);
	}
	await frame();
	const before = own.map(([d]) => d.querySelector("p").getBoundingClientRect().height);
	const ownWidth = root.clientWidth;
	attachEmbedInkOnceReady(root, root, o.path, () => [], undefined, false, sectionsOf(o.blocks, o.source.join("\\n")));
	await Promise.resolve();
	div.style.zoom = "1";
	await frame(); await frame();
	cur = { div, root, own, before, ownWidth };
};
window.runFrames = async () => { await frame(); await frame(); };
window.runRead = () => {
	const { root, own } = cur;
	const rt = root.getBoundingClientRect();
	const pieces = [];
	for (const svg of root.querySelectorAll("svg")) {
		if (svg.getClientRects().length === 0) continue;
		const b = svg.getBoundingClientRect();
		for (const r of svg.querySelectorAll("rect")) {
			if (r.closest("svg") !== svg || r.getAttribute("stroke") !== "#888") continue;
			const box = r.getBoundingClientRect();
			const top = Math.max(box.top, b.top), bottom = Math.min(box.bottom, b.bottom);
			if (bottom - top < 0.5) continue;
			pieces.push({ strip: svg.classList.contains("handwriting-embed-ink-strip"), top: r2(top - rt.top), h: r2(bottom - top), whole: r2(box.top - rt.top) });
		}
	}
	const last = own[own.length - 1][0].querySelector("p").getBoundingClientRect();
	const blocks = own.map(([d]) => { const b = d.querySelector("p").getBoundingClientRect(); return { top: r2(b.top - rt.top), h: r2(b.height) }; });
	return { media: matchMedia("print").matches, pieces, last: { top: r2(last.top - rt.top), h: r2(last.height) },
		strips: root.querySelectorAll("svg.handwriting-embed-ink-strip").length, blocks, before: cur.before ?? [], first: cur.first ?? "",
		ownWidth: cur.ownWidth ?? 0, width: root.clientWidth,
		fontPx: parseFloat(getComputedStyle(own[0][0].querySelector("p")).fontSize) };
};
window.runEnd = async () => {
	window.dispatchEvent(new Event("afterprint"));
	await frame();
	teardownEmbedInk();
	document.body.replaceChildren();
	Platform.isMobileApp = false;
	Platform.isMobile = false;
	cur = null;
};
`;

type Box = { top: number; h: number };
type Read = { media: boolean; pieces: Array<{ strip: boolean; top: number; h: number; whole: number }>; last: Box; strips: number; blocks: Box[]; before: number[]; first: string; fontPx: number; ownWidth: number; width: number };
type W = Window & { runDesk(o: unknown): Promise<void>; runFrames(): Promise<void>; runRead(): Read; runEnd(): Promise<void> };

const LINE = 24;
const PARAGRAPHS = 22;
const SOURCE = [
	...Array.from({ length: PARAGRAPHS }, (_, k) => [`Paragraph ${k + 1} of the notes.`, ""]).flat().slice(0, -1),
	...Array.from({ length: 9 }, () => ""),
	"Summer storms were short but heavy.",
	"",
];
const LAST = SOURCE.indexOf("Summer storms were short but heavy.");
const BLOCKS = [...Array.from({ length: PARAGRAPHS }, (_, k) => 2 * k), LAST];
const PICTURE = { id: "chart", x: 300, y: (2 * (PARAGRAPHS - 1) + 2) * LINE + 6, width: 300, height: 300, z: 0 };
const SETTINGS = { includeName: true, pageSize: "Letter", landscape: false, margin: "2", downscalePercent: 100 };

let browser: Browser;
let page: Page;
const errors: string[] = [];

let script = "";

async function openPage(): Promise<Page> {
	const p = await browser.newPage({ viewport: { width: 785, height: 1025 } });
	p.on("pageerror", e => errors.push(e.message));
	await p.setContent("<!doctype html><html><head></head><body></body></html>");
	await p.addStyleTag({ content: readFileSync(here("../../styles.css"), "utf8") });
	await p.addStyleTag({ content: "body{margin:0;background:white}.markdown-preview-view{font:16px/24px sans-serif}.markdown-preview-view p{margin:16px 0}" });
	await p.addScriptTag({ content: script });
	return p;
}

beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: here("."), loader: "ts", sourcefile: "exportPdfPictureRunPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", alias: { obsidian: here("../obsidian-stub.ts") } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
	page = await openPage();
}, T);
afterAll(async () => { await browser?.close(); });

it("picture-run-pdf-seam: the last paragraph prints at its editor distance under the picture, and the picture prints once across the page end", async () => {
	await page.evaluate((o) => (window as unknown as W).runDesk(o), {
		path: "Rain.md", title: "Rain", source: SOURCE, blocks: BLOCKS, column: 670, settings: SETTINGS, pictures: [PICTURE] });
	await page.emulateMedia({ media: "print" });
	await page.evaluate(() => (window as unknown as W).runFrames());
	const read = await page.evaluate(() => (window as unknown as W).runRead());
	await page.pdf({ format: "Letter", margin: { top: "0.16in", right: "0.16in", bottom: "0.16in", left: "0.16in" }, printBackground: true, scale: 1 });
	await page.emulateMedia({ media: "screen" });
	await page.evaluate(() => (window as unknown as W).runEnd());
	console.log("PICTURE RUN PDF", JSON.stringify(read));

	const zoom = read.last.h / LINE;
	const pieces = [...read.pieces].sort((a, b) => a.top - b.top);
	expect({ media: read.media, strips: read.strips > 0, picture: pieces.length > 0 }, "premise: print media, the ink cut into strips, the picture shown")
		.toEqual({ media: true, strips: true, picture: true });
	const editor = LAST * LINE - PICTURE.y;
	expect(Math.abs((read.last.top - pieces[0]!.top) / zoom - editor), `the last paragraph under the picture's top: print ${(read.last.top - pieces[0]!.top) / zoom}, editor ${editor}`).toBeLessThanOrEqual(2);
	expect(pieces.length, `the picture crosses the page end: ${JSON.stringify(pieces)}`).toBeGreaterThan(1);
	const shown = pieces.reduce((n, p) => n + p.h, 0);
	const seams = pieces.slice(1).map((p, k) => r(p.top - (pieces[k]!.top + pieces[k]!.h)));
	expect({ seams: seams.every(s => Math.abs(s) <= 1), height: Math.abs(shown - PICTURE.height * zoom) <= 1.5 }, `each part once: seams ${JSON.stringify(seams)}, shown ${shown}`)
		.toEqual({ seams: true, height: true });
	expect(errors).toEqual([]);
}, T);

async function printed(o: Record<string, unknown>): Promise<Read> {
	await page.evaluate((x) => (window as unknown as W).runDesk(x), o);
	await page.emulateMedia({ media: "print" });
	await page.evaluate(() => (window as unknown as W).runFrames());
	const read = await page.evaluate(() => (window as unknown as W).runRead());
	await page.emulateMedia({ media: "screen" });
	await page.evaluate(() => (window as unknown as W).runEnd());
	return read;
}

const gapsOf = (read: Read, zoom: number) => read.blocks.slice(1).map((b, k) => r((b.top - (read.blocks[k]!.top + read.blocks[k]!.h)) / zoom));
function whole(read: Read, zoom: number, height: number) {
	const pieces = [...read.pieces].sort((a, b) => a.top - b.top);
	const seams = pieces.slice(1).map((p, k) => r(p.top - (pieces[k]!.top + pieces[k]!.h)));
	return { pieces, ok: pieces.length > 0 && seams.every((s) => Math.abs(s) <= 1) && Math.abs(pieces.reduce((n, p) => n + p.h, 0) - height * zoom) <= 1.5 };
}

const PAPER = 816;
const WIDE: [number, number] = [720, 790];

const WRAPS = ["@wide", "", "Beta.", "", "Gamma.", "", "", "", "", "Delta."];
const WRAPS_BLOCKS = [0, 2, 4, 9];

it("print-wraps-otherwise-before-the-hold: a picture beside Gamma, which lies across no run in the editor, does not drop Delta in a PDF exported with the editor open", async () => {
	const gamma = { id: "gamma", x: 300, y: 120, width: 100, height: 20, z: 0 };
	const read = await printed({ path: "Wraps.md", title: "Wraps", source: WRAPS, wide: WIDE, blocks: WRAPS_BLOCKS, column: 700, paper: PAPER,
		sig: { width: 700, fontPx: 16, charWidth: 8 }, settings: SETTINGS, pictures: [gamma] });
	console.log("PICTURE WRAPS DEFAULT", JSON.stringify(read));
	const zoom = read.last.h / LINE;
	expect({ media: read.media, first: read.first.length > 0, own: Math.round(read.before[0]! / LINE), column: Math.round(read.blocks[0]!.h / zoom / LINE) },
		"premise: A is one row at the container's own width and two at the column").toEqual({ media: true, first: true, own: 1, column: 2 });
	expect(gapsOf(read, zoom)[2], "Delta does not drop: nothing lies across the run under Gamma in the editor").toBeCloseTo(16, 0);
	const { pieces } = whole(read, zoom, gamma.height);
	expect(Math.abs((pieces[0]!.top - read.blocks[2]!.top) / zoom), `the picture beside Gamma: picture ${pieces[0]?.top}, Gamma ${read.blocks[2]!.top}`).toBeLessThanOrEqual(2);
	expect(errors).toEqual([]);
}, T);

const TWO_RUNS = ["@wide", "", "Beta.", "", "", "", "Gamma.", "", "", "", "Delta."];
const TWO_RUNS_BLOCKS = [0, 2, 6, 10];

it("print-at-the-line-box-minimal-wraps: under a theme whose .cm-content is the whole pane, a picture across the run above Gamma keeps that run, keeps its line and prints whole", async () => {
	const across = { id: "across", x: 300, y: 150, width: 100, height: 30, z: 0 };
	const read = await printed({ path: "Runs.md", title: "Runs", source: TWO_RUNS, wide: WIDE, blocks: TWO_RUNS_BLOCKS, column: 648, paper: PAPER,
		sig: { width: 1383, fontPx: 16, charWidth: 8 }, settings: SETTINGS, pictures: [across] });
	console.log("PICTURE WRAPS MINIMAL", JSON.stringify(read));
	const zoom = read.last.h / LINE;
	expect({ media: read.media, own: Math.round(read.before[0]! / LINE), column: Math.round(read.blocks[0]!.h / zoom / LINE) },
		"premise: A is one row at the container's own width and two at the column").toEqual({ media: true, own: 1, column: 2 });
	const gaps = gapsOf(read, zoom);
	expect(gaps[1], `the run the picture lies across at its editor height: gaps ${JSON.stringify(gaps)}`).toBeCloseTo(3 * LINE, 0);
	expect(gaps[2], `the run under Gamma folded: gaps ${JSON.stringify(gaps)}`).toBeCloseTo(16, 0);
	const { pieces, ok } = whole(read, zoom, across.height);
	expect(Math.abs((read.blocks[2]!.top - pieces[0]!.top) / zoom - 18), `the picture 18 above Gamma's top: picture ${pieces[0]?.top}, Gamma ${read.blocks[2]!.top}`).toBeLessThanOrEqual(2);
	expect(ok, `the picture prints whole: ${JSON.stringify(pieces)}`).toBe(true);
	expect(errors).toEqual([]);
}, T);

it("print-text-size-not-the-editors: a print laid out at the editor's column in a larger text size wraps otherwise, so the picture keeps no run there", async () => {
	const read = await printed({ path: "Rain.md", title: "Rain", source: SOURCE, blocks: BLOCKS, column: 670, sig: { width: 670, fontPx: 16, charWidth: 8 }, font: 20,
		settings: SETTINGS, pictures: [PICTURE] });
	console.log("PICTURE RUN PDF FONT", JSON.stringify({ fontPx: read.fontPx, last: read.last, pieces: read.pieces, gaps: gapsOf(read, read.last.h / LINE).slice(-2) }));
	expect({ media: read.media, fontPx: read.fontPx }, "premise: the print's text is 20 px against the editor's 16").toEqual({ media: true, fontPx: 20 });
	expect(gapsOf(read, read.last.h / LINE).at(-1), "the run stays folded, as before pictures found their lines").toBeCloseTo(16, 0);
	expect(errors).toEqual([]);
}, T);

it("control-picture-run-pdf-with-the-editor-open: the rain chart, exported with the editor open, keeps its run and prints the picture once", async () => {
	const read = await printed({ path: "Rain.md", title: "Rain", source: SOURCE, blocks: BLOCKS, column: 670, sig: { width: 670, fontPx: 16, charWidth: 8 },
		settings: SETTINGS, pictures: [PICTURE] });
	console.log("PICTURE RUN PDF EDITOR", JSON.stringify(read));
	const zoom = read.last.h / LINE;
	expect(gapsOf(read, zoom).at(-1), "the nine blank lines at their editor height").toBeCloseTo(9 * LINE, 0);
	const { pieces, ok } = whole(read, zoom, PICTURE.height);
	expect(Math.abs((read.last.top - pieces[0]!.top) / zoom - (LAST * LINE - PICTURE.y)), `the last paragraph under the picture's top: ${JSON.stringify(pieces)}`).toBeLessThanOrEqual(2);
	expect(ok, `the picture prints once: ${JSON.stringify(pieces)}`).toBe(true);
	expect(errors).toEqual([]);
}, T);

const FIRST = ["Rain fell most in the winter months.", "", "", "", "", "", "Summer storms were short but heavy."];
const FIRST_BLOCKS = [0, 6];
const BESIDE_FIRST = { id: "first", x: 120, y: 6, width: 100, height: 120, z: 0 };
const UNDER_FIRST = 6 * LINE - BESIDE_FIRST.y;

function expectBesideFirst(read: Read): void {
	const zoom = read.last.h / LINE;
	const gaps = gapsOf(read, zoom);
	expect(gaps[0], `the five blank lines at their editor height: gaps ${JSON.stringify(gaps)}`).toBeCloseTo(5 * LINE, 0);
	const { pieces, ok } = whole(read, zoom, BESIDE_FIRST.height);
	expect(ok, `the picture prints whole, each part once: ${JSON.stringify(pieces)}`).toBe(true);
	expect(Math.abs((read.blocks[1]!.top - pieces[0]!.top) / zoom - UNDER_FIRST), `the paragraph under the run, under the picture's top: picture ${pieces[0]?.top}, paragraph ${read.blocks[1]!.top}`).toBeLessThanOrEqual(2);
	expect(Math.abs((pieces[0]!.top - read.blocks[0]!.top) / zoom - BESIDE_FIRST.y), `the picture beside the first paragraph: picture ${pieces[0]?.top}, paragraph ${read.blocks[0]!.top}`).toBeLessThanOrEqual(2);
}

it("print-picture-beside-the-first-block: a picture beside the first paragraph, placed the same before and after the print is laid out at the column, prints whole with the text under it as in the editor", async () => {
	const read = await printed({ path: "First.md", title: "First", source: FIRST, blocks: FIRST_BLOCKS, column: 700, paper: PAPER,
		sig: { width: 700, fontPx: 16, charWidth: 8 }, settings: SETTINGS, pictures: [BESIDE_FIRST] });
	console.log("PICTURE BESIDE FIRST", JSON.stringify(read));
	expect({ media: read.media, strips: read.strips > 0, own: Math.round(read.before[0]! / LINE), column: Math.round(read.blocks[0]!.h / (read.last.h / LINE) / LINE) },
		"premise: print media, strips cut, the first paragraph one row at the container's own width and at the column").toEqual({ media: true, strips: true, own: 1, column: 1 });
	expectBesideFirst(read);
	expect(errors).toEqual([]);
}, T);

const FIRST_INK = [...FIRST, "", "", "", "", "", "The dry months were June and July."];
const FIRST_INK_BLOCKS = [0, 6, 12];

it("print-picture-beside-the-first-block-ink-run: with ink keeping another run open, the picture's own run is laid too and the picture prints whole", async () => {
	const read = await printed({ path: "First.md", title: "First", source: FIRST_INK, blocks: FIRST_INK_BLOCKS, column: 700, paper: PAPER,
		sig: { width: 700, fontPx: 16, charWidth: 8 }, settings: SETTINGS, pictures: [BESIDE_FIRST], ink: [9] });
	console.log("PICTURE BESIDE FIRST INK", JSON.stringify(read));
	const zoom = read.last.h / LINE;
	expect({ media: read.media, strips: read.strips > 0 }, "premise: print media, strips cut").toEqual({ media: true, strips: true });
	expect(gapsOf(read, zoom)[1], `the run the ink keeps at its editor height: gaps ${JSON.stringify(gapsOf(read, zoom))}`).toBeCloseTo(5 * LINE, 0);
	expectBesideFirst(read);
	expect(errors).toEqual([]);
}, T);

const SHORT = ["Rain fell most in the winter months.", "", "The dry months were June and July.", ...Array.from({ length: 9 }, () => ""), "Summer storms were short but heavy.", ""];
const SHORT_LAST = SHORT.indexOf("Summer storms were short but heavy.");
const SHORT_BLOCKS = [0, 2, SHORT_LAST];
const SHORT_PICTURE = { id: "chart", x: 20, y: 4 * LINE + 6, width: 200, height: 240, z: 0 };
type Embed = { root: boolean; picture: number | null; last: number | null; probe: unknown; gaps: number[] };

it("picture-in-an-embed: in the note shown inside another note, the last paragraph stays at its editor distance under the picture", async () => {
	const read = await page.evaluate((o) => (window as unknown as W & { runEmbed(o: unknown): Promise<Embed> }).runEmbed(o), {
		path: "Rain.md", host: "The rain chart, embedded:", source: SHORT, blocks: SHORT_BLOCKS, column: 670, pictures: [SHORT_PICTURE] });
	console.log("PICTURE RUN EMBED", JSON.stringify(read));
	expect({ root: read.root, placed: read.picture !== null, measured: read.last !== null }, "premise: the embed's content box is the root, the picture placed, the blocks measured")
		.toEqual({ root: true, placed: true, measured: true });
	expect(read.gaps[1], "the nine blank lines at their editor height").toBeCloseTo(9 * LINE, 0);
	const editor = SHORT_LAST * LINE - SHORT_PICTURE.y;
	expect(Math.abs(read.last! - read.picture! - editor), `embed: last paragraph ${read.last}, picture ${read.picture}, editor ${editor}`).toBeLessThanOrEqual(2);
	expect(errors).toEqual([]);
}, T);

it("picture-run-phone-export: a phone's Export to PDF prints the last paragraph at its editor distance under the picture, the picture once", async () => {
	const phone = await openPage();
	await phone.evaluate((o) => (window as unknown as W & { runPhone(o: unknown): Promise<void> }).runPhone(o), {
		path: "Rain.md", title: "Rain", source: SHORT, blocks: SHORT_BLOCKS, column: 360, settings: SETTINGS, pictures: [SHORT_PICTURE] });
	const read = await phone.evaluate(() => (window as unknown as W).runRead());
	await phone.evaluate(() => (window as unknown as W).runEnd());
	await phone.close();
	console.log("PICTURE RUN PHONE", JSON.stringify(read));
	const zoom = read.last.h / LINE;
	const pieces = [...read.pieces].sort((a, b) => a.top - b.top);
	expect({ strips: read.strips > 0, picture: pieces.length > 0 }, "premise: the ink cut into strips, the picture shown").toEqual({ strips: true, picture: true });
	const editor = SHORT_LAST * LINE - SHORT_PICTURE.y;
	expect(Math.abs((read.last.top - pieces[0]!.top) / zoom - editor), `phone: print ${(read.last.top - pieces[0]!.top) / zoom}, editor ${editor}`).toBeLessThanOrEqual(2);
	const shown = pieces.reduce((n, p) => n + p.h, 0);
	const seams = pieces.slice(1).map((p, k) => r(p.top - (pieces[k]!.top + pieces[k]!.h)));
	expect({ seams: seams.every(s => Math.abs(s) <= 1), height: Math.abs(shown - SHORT_PICTURE.height * zoom) <= 1.5 }, `each part once: seams ${JSON.stringify(seams)}, shown ${shown}`)
		.toEqual({ seams: true, height: true });
	expect(errors).toEqual([]);
}, T);

async function phoneWide(o: Record<string, unknown>): Promise<Read> {
	const phone = await openPage();
	await phone.evaluate((x) => (window as unknown as W & { runPhone(o: unknown): Promise<void> }).runPhone(x),
		{ title: "Rain", column: 360, own: 500, sig: { width: 360, fontPx: 16, charWidth: 8 }, settings: SETTINGS, ...o });
	const read = await phone.evaluate(() => (window as unknown as W).runRead());
	await phone.evaluate(() => (window as unknown as W).runEnd());
	await phone.close();
	return read;
}

it("picture-phone-export-wider-root-beside-the-first-block: a phone's export whose root is wider than the editor's column prints a picture beside the first paragraph whole, the text under it as in the editor", async () => {
	const read = await phoneWide({ path: "First.md", source: FIRST, blocks: FIRST_BLOCKS, pictures: [BESIDE_FIRST] });
	console.log("PICTURE PHONE WIDE FIRST", JSON.stringify(read));
	expect({ strips: read.strips > 0, own: read.ownWidth, width: read.width, rows: Math.round(read.before[0]! / LINE) },
		"premise: strips cut, the root 500 wide before the build and 360 after, the first paragraph one row").toEqual({ strips: true, own: 500, width: 360, rows: 1 });
	expectBesideFirst(read);
	expect(errors).toEqual([]);
}, T);

it("picture-run-phone-export-wider-root: a phone's export whose root is wider than the editor's column prints the rain chart once, the last paragraph at its editor distance under it", async () => {
	const read = await phoneWide({ path: "Rain.md", source: SHORT, blocks: SHORT_BLOCKS, pictures: [SHORT_PICTURE] });
	console.log("PICTURE PHONE WIDE RUN", JSON.stringify(read));
	expect({ strips: read.strips > 0, own: read.ownWidth, width: read.width }, "premise: strips cut, the root 500 wide before the build and 360 after").toEqual({ strips: true, own: 500, width: 360 });
	const zoom = read.last.h / LINE;
	expect(gapsOf(read, zoom)[1], "the nine blank lines at their editor height").toBeCloseTo(9 * LINE, 0);
	const { pieces, ok } = whole(read, zoom, SHORT_PICTURE.height);
	expect(ok, `the picture prints once: ${JSON.stringify(pieces)}`).toBe(true);
	expect(Math.abs((read.last.top - pieces[0]!.top) / zoom - (SHORT_LAST * LINE - SHORT_PICTURE.y)), `the last paragraph under the picture's top: ${JSON.stringify(pieces)}`).toBeLessThanOrEqual(2);
	expect(errors).toEqual([]);
}, T);

function r(v: number) { return Math.round(v * 100) / 100; }
