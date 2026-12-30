import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const T = 120_000;

const PAGE = `
import { Platform } from "obsidian";
import { attachEmbedInkOnceReady, initEmbedInkAttachments, initEmbedInkColumnWidth, initEmbedInkLineSignature, initEmbedInkRefresh, teardownEmbedInk } from "../../src/inline/EmbedInk";
import { initEmbedInkPrintCanvas, initEmbedInkPrintPaper } from "../../src/inline/EmbedInkPrint";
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
const INNER = "Inner.md";

let cur = null;
const strokeOf = (s, source, column) => {
	const pad = 5.5, y = s.line === undefined ? s.y : 24 * s.line + 12;
	const points = Array.from({ length: 9 }, (_, j) => ({ x: s.x0 + (s.x1 - s.x0) * j / 8, y, pressure: 0.5, t: j * 9 }));
	const bbox = { x: s.x0 - pad, y: y - pad, width: s.x1 - s.x0 + 2 * pad, height: 2 * pad };
	const out = { id: s.color, tool: "pen", color: s.color, width: 3, createdAt: 0, points, bbox };
	if (s.line !== undefined) out.lineAnchor = { line: s.line + 1, top: 24 * s.line, key: lineKey(source[s.line]), width: column, fontPx: 16, y: bbox.y };
	return out;
};
const wire = (o) => {
	teardownEmbedInk();
	document.body.replaceChildren();
	initEmbedInkColumnWidth(() => (o.hidden && matchMedia("print").matches ? null : o.column));
	initEmbedInkLineSignature((p) => (p === o.path ? { width: o.column, fontPx: 16, charWidth: 8 } : null));
	initEmbedInkPrintPaper(() => o.settings);
	initEmbedInkPrintCanvas(o.canvas ? () => true : null);
	initEmbedInkAttachments((p) => (p === o.path ? o.records : []));
	provideImages({ images: (p) => (p === o.path ? o.pictures : p === INNER ? o.inner.pictures : []), byPath: new Map() }, {}, () => {});
	const strokes = o.strokes.map((s) => strokeOf(s, o.source, o.column));
	const inner = o.inner.strokes.map((s) => strokeOf(s, ["Inner."], o.column));
	const inkOf = (p) => (p === o.path ? strokes : p === INNER ? inner : []);
	initEmbedInkRefresh(inkOf);
	return inkOf;
};
const build = (o, div) => {
	const root = div.appendChild(document.createElement("div"));
	root.className = "markdown-preview-view markdown-rendered";
	root.appendChild(document.createElement("h1")).textContent = "Walk";
	const own = [];
	let embed = null;
	for (const line of o.blocks) {
		const d = root.appendChild(document.createElement("div"));
		if (o.source[line].startsWith("~~~")) {
			const picture = d.appendChild(document.createElement("div"));
			picture.className = "handwriting-block-picture";
			picture.setAttribute("data-handwriting-block", "block1");
			picture.style.height = "120px";
		} else if (o.source[line].startsWith("![[")) {
			const span = d.appendChild(document.createElement("p")).appendChild(document.createElement("span"));
			span.className = "internal-embed markdown-embed inline-embed is-loaded";
			const content = span.appendChild(document.createElement("div"));
			content.className = "markdown-embed-content";
			embed = content.appendChild(document.createElement("div"));
			embed.className = "markdown-preview-view markdown-rendered";
			embed.appendChild(document.createElement("p")).textContent = "Inner.";
		} else d.appendChild(document.createElement("p")).textContent = o.source[line];
		own.push([d, line]);
	}
	return { root, own, embed };
};
const look = () => {
	const { div, root } = cur, boxOf = (el) => { const b = el.getBoundingClientRect(); return [r2(b.left), r2(b.top), r2(b.width), r2(b.height)]; };
	const canvas = root.querySelector(":scope > canvas.handwriting-embed-ink"), p = root.querySelector(":scope > div > p");
	const layers = [], pictures = [], ink = [];
	for (const svg of root.querySelectorAll("svg.handwriting-embed-ink, svg.handwriting-embed-ink-strip, .handwriting-picture-behind > svg")) {
		const v = svg.viewBox.baseVal;
		if (svg.getClientRects().length === 0 || !v || !(v.width > 0)) continue;
		const b = svg.getBoundingClientRect(), kx = b.width / v.width, ky = b.height / v.height;
		layers.push(boxOf(svg).join(" ") + " of " + svg.getAttribute("viewBox"));
		const cut = (x, y, w, h) => ({ left: r2(Math.max(b.left, b.left + (x - v.x) * kx)), right: r2(Math.min(b.right, b.left + (x + w - v.x) * kx)),
			top: r2(Math.max(b.top, b.top + (y - v.y) * ky)), bottom: r2(Math.min(b.bottom, b.top + (y + h - v.y) * ky)) });
		for (const el of svg.querySelectorAll('rect[stroke="#888"]')) {
			const [x, y, w, h] = ["x", "y", "width", "height"].map((n) => parseFloat(el.getAttribute(n)));
			const at = cut(x, y, w, h);
			if (at.bottom - at.top >= 0.1) pictures.push({ ...at, name: w + "x" + h, behind: !!svg.closest(".handwriting-picture-behind") });
		}
		for (const el of svg.querySelectorAll("path")) {
			const k = el.getBBox(), at = cut(k.x, k.y, k.width, k.height);
			if (at.bottom - at.top >= 0.1) ink.push({ ...at, name: el.getAttribute("fill") });
		}
	}
	return { media: matchMedia("print").matches, scale: p.getBoundingClientRect().width / p.offsetWidth, paper: r2(div.getBoundingClientRect().width), zoom: root.style.zoom, width: root.style.width, paddingLeft: root.style.paddingLeft,
		paddingTop: root.style.paddingTop, minHeight: root.style.minHeight, style: root.getAttribute("style") ?? "", canvasLeft: canvas ? canvas.style.left : "",
		root: boxOf(root), words: [...root.querySelectorAll(":scope > div > p")].map(boxOf), others: [...root.querySelectorAll(".handwriting-block-picture, .markdown-embed-content")].map(boxOf),
		layers, pictures, ink };
};
window.mount = async (o) => {
	document.body.className = "theme-light";
	Platform.isMobileApp = false;
	Platform.isMobile = false;
	const inkOf = wire(o);
	const div = document.body.appendChild(document.createElement("div"));
	div.className = "print";
	const { root, own, embed } = build(o, div);
	const text = o.source.join("\\n");
	await frame();
	for (const [el, line] of own) attachEmbedInkOnceReady(el, root, o.path, () => inkOf(o.path), undefined, false, {
		section: () => ({ text, lineStart: line, lineEnd: line }), cached: () => null });
	if (embed) attachEmbedInkOnceReady(embed, embed, INNER, () => inkOf(INNER), undefined, false, {
		section: () => null, cached: () => ({ sections: [{ type: "paragraph", lineStart: 0, lineEnd: 0 }], text: "Inner." }) });
	await frame(); await frame();
	const ends = new AbortController(), signal = ends.signal;
	cur = { div, root, ends, taken: { calls: 0 } };
	cur.taken.before = look();
	window.addEventListener("beforeprint", () => { cur.taken.calls++; cur.taken.screen = look(); cur.taken.first ??= cur.taken.screen; }, { signal });
	matchMedia("print").addEventListener("change", (e) => { if (e.matches) cur.taken.printed = look(); }, { signal });
	window.addEventListener("afterprint", () => { cur.taken.back = look(); }, { signal });
};
window.taken = () => cur.taken;
window.look = look;
window.fire = async (name) => { window.dispatchEvent(new Event(name)); await frame(); await frame(); };
window.frames2 = async () => { await frame(); await frame(); };
window.unmount = () => {
	cur?.ends?.abort();
	teardownEmbedInk();
	document.body.replaceChildren();
	Platform.isMobileApp = false;
	Platform.isMobile = false;
	cur = null;
};
const built = async (zoom) => {
	cur.div.style.zoom = zoom;
	for (let k = 0; k < 6; k++) await Promise.resolve();
	return look();
};
window.phone = async (o) => {
	document.body.className = "is-mobile is-phone theme-dark";
	Platform.isMobileApp = true;
	Platform.isMobile = true;
	const inkOf = wire(o);
	const div = document.body.appendChild(document.createElement("div"));
	div.className = "print theme-light";
	const { root } = build(o, div);
	await frame();
	attachEmbedInkOnceReady(root, root, o.path, () => inkOf(o.path), undefined, false, { section: () => null,
		cached: () => ({ sections: o.blocks.map((l) => ({ type: "paragraph", lineStart: l, lineEnd: l })), text: o.source.join("\\n") }) });
	await frame(); await frame();
	cur = { div, root, o };
	return built("1");
};
window.phoneAgain = async (pictures, zoom) => {
	await frame(); await frame();
	cur.o.pictures = pictures;
	return built(zoom);
};
`;

type Rect = [number, number, number, number];
type Piece = { left: number; right: number; top: number; bottom: number; name: string; behind?: boolean };
interface Look {
	media: boolean; scale: number; paper: number; zoom: string; width: string; paddingLeft: string; paddingTop: string; minHeight: string; style: string; canvasLeft: string;
	root: Rect; words: Rect[]; others: Rect[]; layers: string[]; pictures: Piece[]; ink: Piece[];
}
interface Taken { calls: number; before: Look; first: Look; screen: Look; printed: Look; back: Look }
interface Exported extends Taken { pages: number }
interface Picture { id: string; x: number; y: number; width: number; height: number; z: number }
interface Ink { color: string; x0: number; x1: number; y?: number; line?: number }
interface Settings { includeName: boolean; pageSize: string; landscape: boolean; margin: string; downscalePercent: number }
interface Note {
	path: string; source: string[]; blocks: number[]; column: number; settings: Settings | null; canvas: boolean;
	hidden: boolean;
	pictures: Picture[]; strokes: Ink[]; records: unknown[]; inner: { pictures: Picture[]; strokes: Ink[] };
}
type W = Window & {
	mount(o: Note): Promise<void>; taken(): Taken; look(): Look; fire(name: string): Promise<void>; frames2(): Promise<void>; unmount(): void; phone(o: Note): Promise<Look>; phoneAgain(pictures: Picture[], zoom: string): Promise<Look>;
};

const COLUMN = 700;
const PAD = 32;
const INK_PAD = 16;
const PAGE_SIZE = { Letter: [8.5, 11], A5: [5.83, 8.27] } as const;
type Size = keyof typeof PAGE_SIZE;
const settingsOf = (pageSize: Size, margin: "0" | "1"): Settings => ({ includeName: true, pageSize, landscape: false, margin, downscalePercent: 100 });
const inches = (margin: string) => (margin === "1" ? 0 : 0.4);
const paperOf = (size: Size, margin: string) => (PAGE_SIZE[size][0] - 2 * inches(margin)) * 96;

function note(o: Partial<Note> & { n?: number; more?: string[] }): Note {
	const { n = 60, more = [], ...rest } = o;
	const source = Array.from({ length: n }, (_, k) => [`Line ${k + 1} of the walk.`, ""]).flat();
	const blocks = Array.from({ length: n }, (_, k) => 2 * k);
	for (const line of more) {
		blocks.push(source.length);
		source.push(line, "");
	}
	return { path: "Walk.md", source, blocks, column: COLUMN, settings: settingsOf("Letter", "0"), canvas: false, hidden: false, pictures: [], strokes: [], records: [],
		inner: { pictures: [], strokes: [] }, ...rest };
}

const A: Picture = { id: "a", x: -20, y: 2 * 48, width: 100, height: 80, z: 0 };
const B: Picture = { id: "b", x: -100, y: 5 * 48, width: 200, height: 100, z: 1 };
const C: Picture = { id: "c", x: -150, y: 10 * 48, width: 110, height: 80, z: 2 };
const D: Picture = { id: "d", x: -150, y: 14 * 48, width: 90, height: 70, z: -1 };
const RIGHT: Picture = { id: "right", x: 640, y: 6 * 48, width: 300, height: 90, z: 3 };
const INTO: Ink = { color: "#ff00ff", x0: -140, x1: 10, y: 12 * 48 + 12 };
const ON_LINE: Ink = { color: "#0000ff", x0: 10, x1: 46, line: 6 };

let browser: Browser;
let page: Page;
let script = "";
const errors: string[] = [];

async function openPage(): Promise<Page> {
	const p = await browser.newPage({ viewport: { width: 1000, height: 900 } });
	p.on("pageerror", e => errors.push(e.message));
	await p.setContent("<!doctype html><html><head></head><body></body></html>");
	await p.addStyleTag({ content: readFileSync(here("../../styles.css"), "utf8") });
	await p.addStyleTag({ content: "body{margin:0;background:white}.markdown-preview-view{position:relative;box-sizing:border-box;padding:32px;font:16px/24px sans-serif;white-space:nowrap}.print>.markdown-preview-view{height:800px}"
		+ ".markdown-preview-view h1{margin:0 0 24px;font:24px/32px sans-serif}.markdown-preview-view p{margin:24px 0}.markdown-embed-content>.markdown-preview-view{padding:0 24px}" });
	await p.addScriptTag({ content: script });
	return p;
}

beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: here("."), loader: "ts", sourcefile: "exportPdfPictureLeftPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", alias: { obsidian: here("../obsidian-stub.ts") } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
	page = await openPage();
}, T);
afterAll(async () => { await browser?.close(); });

const pageCount = (pdf: Uint8Array) => (new TextDecoder("latin1").decode(pdf).match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;

async function exported(o: Note): Promise<Exported> {
	const size = (o.settings?.pageSize ?? "Letter") as Size, margin = `${inches(o.settings?.margin ?? "0")}in`;
	await page.evaluate((x) => (window as unknown as W).mount(x), o);
	const pdf = await page.pdf({ format: size, margin: { top: margin, right: margin, bottom: margin, left: margin }, printBackground: true, scale: 1 });
	const taken = await page.evaluate(() => (window as unknown as W).taken());
	await page.evaluate(() => (window as unknown as W).unmount());
	const out = { ...taken, pages: pageCount(pdf) };
	expect({ screen: out.screen?.media, printed: out.printed?.media, back: out.back?.media }, "premise: Chromium ran the screen call, the print call and the end").toEqual({ screen: false, printed: true, back: false });
	expect(errors).toEqual([]);
	return out;
}

async function laidOut(o: Note): Promise<Look> {
	await page.setViewportSize({ width: Math.floor(paperOf("Letter", "0")), height: 979 });
	await page.evaluate((x) => (window as unknown as W).mount(x), o);
	await page.evaluate(() => (window as unknown as W).fire("beforeprint"));
	await page.emulateMedia({ media: "print" });
	await page.evaluate(() => (window as unknown as W).frames2());
	const read = await page.evaluate(() => (window as unknown as W).look());
	await page.emulateMedia({ media: null });
	await page.evaluate(() => (window as unknown as W).fire("afterprint"));
	await page.evaluate(() => (window as unknown as W).unmount());
	await page.setViewportSize({ width: 1000, height: 900 });
	expect(read.media, "premise: the print media").toBe(true);
	expect(errors).toEqual([]);
	return read;
}

const zoomOf = (l: Look) => l.scale;
const sum = (list: number[]) => list.reduce((n, v) => n + v, 0);

function shownOf(pieces: Piece[], name: string) {
	const own = pieces.filter(p => p.name === name);
	return { pieces: own.length, left: Math.min(...own.map(p => p.left)), right: Math.max(...own.map(p => p.right)), height: sum(own.map(p => p.bottom - p.top)), behind: own.every(p => p.behind === true) };
}

function expectWhole(l: Look, pictures: Picture[], what: string, right = l.paper): void {
	const zoom = zoomOf(l), [textLeft, , textWidth] = l.words[0]!;
	expect(textLeft + textWidth, `the text's column on the page, ${what}`).toBeLessThanOrEqual(right + 0.1);
	for (const p of pictures) {
		const got = shownOf(l.pictures, `${p.width}x${p.height}`), says = `${what}, picture ${p.id}: ${JSON.stringify(got)} at zoom ${zoom} on ${right}`;
		expect(got.pieces, says).toBeGreaterThan(0);
		expect(got.left, `on the page at the left, ${says}`).toBeGreaterThanOrEqual(-0.1);
		expect(got.right, `on the page at the right, ${says}`).toBeLessThanOrEqual(right + 0.1);
		expect(Math.abs(got.right - got.left - p.width * zoom), `its whole width, ${says}`).toBeLessThanOrEqual(0.6);
		expect(Math.abs(got.height - p.height * zoom), `its whole height once, ${says}`).toBeLessThanOrEqual(1.5);
		expect(Math.abs((got.left - l.words[0]![0]) / zoom - p.x), `its place beside the text, ${says}`).toBeLessThanOrEqual(0.6);
		expect(got.behind, `behind the text or over it, ${says}`).toBe(p.z < 0);
	}
}

function expectInk(l: Look, s: Ink, what: string): void {
	const zoom = zoomOf(l), got = shownOf(l.ink, s.color), says = `${what}: ${JSON.stringify(got)}`;
	expect(got.left, `on the page, ${says}`).toBeGreaterThanOrEqual(-0.1);
	expect(Math.abs((got.left - l.words[0]![0]) / zoom - s.x0), `its left end, ${says}`).toBeLessThanOrEqual(2.5);
	expect(Math.abs((got.right - l.words[0]![0]) / zoom - s.x1), `its right end, ${says}`).toBeLessThanOrEqual(2.5);
}

const fitted = (paper: number, reach: number, right = COLUMN) => Math.min(1, paper / (2 * PAD + (reach > PAD ? reach - PAD + INK_PAD : 0) + right));

it("print-picture-left-ordinary: every picture left of the text prints whole, in front and behind, with the ink in that room, all in place beside the text", async () => {
	const o = note({ pictures: [A, B, C, D], strokes: [INTO, ON_LINE] });
	const print = await exported(o), flat = await laidOut(o);
	expectWhole(print.first, [A, B, C, D], "as the export begins, before any frame");
	console.log("PICTURE LEFT ordinary", JSON.stringify({ pages: print.pages, calls: print.calls, zoom: print.printed.zoom, pictures: print.printed.pictures, ink: print.printed.ink }));
	for (const [l, what] of [[print.printed, "in the PDF"], [flat, "laid out"]] as const) {
		expectWhole(l, [A, B, C, D], what);
		expectInk(l, INTO, `the ink in the room, ${what}`);
		expectInk(l, ON_LINE, `the ink on a line, ${what}`);
		expect(zoomOf(l), `the width fitted and no smaller, ${what}`).toBeCloseTo(fitted(paperOf("Letter", "0"), 150), 2);
	}
	for (const p of [A, B, C, D]) {
		const top = Math.min(...flat.pictures.filter(k => k.name === `${p.width}x${p.height}`).map(k => k.top));
		expect(Math.abs((top - flat.words[p.y / 48]![1]) / zoomOf(flat)), `picture ${p.id} level with its paragraph`).toBeLessThanOrEqual(1);
	}
}, T);

it("print-picture-left-only: with no ink in the note a picture left of the text prints whole", async () => {
	expectWhole((await exported(note({ pictures: [C] }))).printed, [C], "alone");
}, T);

it("print-picture-left-canvas: in an Infinite canvas note a picture left of the text keeps the pages and prints as in an ordinary note", async () => {
	const o = note({ n: 120, pictures: [C, D], strokes: [ON_LINE] });
	const plain = await exported(o), canvas = await exported({ ...o, canvas: true });
	console.log("PICTURE LEFT canvas", JSON.stringify({ pages: [plain.pages, canvas.pages], zoom: [plain.printed.zoom, canvas.printed.zoom] }));
	expectWhole(canvas.printed, [C, D], "canvas");
	expect(canvas.pages, "pages of text, not one page").toBeGreaterThan(3);
	expect(zoomOf(canvas.printed), "the width fitted, the height not").toBeCloseTo(fitted(paperOf("Letter", "0"), 150), 2);
	expect(layoutOf(canvas)).toBe(layoutOf(plain));
}, T);

it("print-picture-left-canvas-ink-left: ink left of the text still makes a canvas note one page, a picture left of it whole on that page", async () => {
	const print = await exported(note({ n: 120, canvas: true, pictures: [C], strokes: [{ ...INTO, x0: -300 }] }));
	expect(print.pages).toBe(1);
	expectWhole(print.printed, [C], "one page");
	expectInk(print.printed, { ...INTO, x0: -300 }, "the ink that makes the one page");
}, T);

it("print-picture-left-paper: a picture left of the text is whole on Letter and A5, with the default margin and with none", async () => {
	for (const size of ["Letter", "A5"] as const) for (const margin of ["0", "1"] as const) {
		const print = await exported(note({ pictures: [A, C, D], strokes: [INTO], settings: settingsOf(size, margin) }));
		expectWhole(print.printed, [A, C, D], `${size}, margin ${margin}`);
		expectInk(print.printed, INTO, `${size}, margin ${margin}`);
		expect(zoomOf(print.printed), `${size}, margin ${margin}`).toBeCloseTo(fitted(paperOf(size, margin), 150), 2);
	}
}, T);

it("print-picture-left-and-right: one picture left of the text and one far right of it are both whole", async () => {
	const print = await exported(note({ pictures: [C, RIGHT], strokes: [ON_LINE] }));
	expectWhole(print.printed, [C, RIGHT], "left and right");
	expect(zoomOf(print.printed)).toBeCloseTo(fitted(paperOf("Letter", "0"), 150, RIGHT.x + RIGHT.width + INK_PAD), 2);
}, T);

it("print-picture-left-no-saved-settings: with the export dialog's saved values missing the paper is measured, also under a room wider than the paper", async () => {
	for (const x of [-150, -1600]) {
		const { printed } = await exported(note({ pictures: [{ ...C, x }], strokes: [ON_LINE], settings: null }));
		if (x === -1600) expect(printed.paper, "premise: the room is wider than the page").toBeLessThan(1600 - PAD);
		expectWhole(printed, [{ ...C, x }], `no saved values, a picture at ${x}`);
		expect(zoomOf(printed), `the paper measured without the room, a picture at ${x}`).toBeCloseTo(fitted(printed.paper, -x), 2);
	}
}, T);

it("print-picture-left-column-not-read: an editor whose column cannot be read in print media prints the picture whole too, in both kinds of note", async () => {
	for (const canvas of [false, true]) {
		const print = await exported(note({ pictures: [C, D], strokes: [INTO], hidden: true, canvas: canvas }));
		if (!canvas) expectInk(print.printed, INTO, "ordinary note");
		expectWhole(print.printed, [C, D], canvas ? "canvas note" : "ordinary note");
	}
}, T);

it("print-picture-left-attached: a picture attached to text prints whole where its text took it, left of the text", async () => {
	const tied: Picture = { id: "tied", x: 60, y: 8 * 48, width: 120, height: 60, z: 0 };
	const record = { opaque: true, id: "pin", raw: { v: 3, id: "pin", ref: { x: 0, y: 8 * 48 }, image: "tied", target: { kind: "range", from: 0, to: 4, text: "Line", before: "", after: "" },
		layout: { width: COLUMN, font: 16 }, probe: { id: "tied", x: 60, y: 8 * 48 }, shown: { dx: -200, dy: 0 } } };
	const print = await exported(note({ pictures: [tied], strokes: [ON_LINE], records: [record] }));
	expectWhole(print.printed, [{ ...tied, x: -140 }], "attached");
}, T);

it("print-picture-left-tall: a tall picture left of the text across a page end is cut in strips that meet, no part missing or twice", async () => {
	const tall: Picture = { id: "tall", x: -150, y: 4 * 48, width: 130, height: 1500, z: 0 };
	const o = note({ pictures: [tall], strokes: [INTO] });
	const print = await exported(o), flat = await laidOut(o);
	expect(print.pages, "premise: more than one page").toBeGreaterThan(1);
	expectWhole(flat, [tall], "laid out");
	const pieces = flat.pictures.filter(p => p.name === "130x1500").sort((a, b) => a.top - b.top);
	const seams = pieces.slice(1).map((p, k) => p.top - pieces[k]!.bottom);
	expect(pieces.length, "premise: more than one strip").toBeGreaterThan(5);
	expect(seams.filter(s => Math.abs(s) > 0.5), `the strips meet: ${JSON.stringify(seams)}`).toEqual([]);
	const inPdf = shownOf(print.printed.pictures, "130x1500");
	expect({ left: inPdf.left >= -0.1, wide: Math.abs(inPdf.right - inPdf.left - 130 * zoomOf(print.printed)) <= 0.6 }, JSON.stringify(inPdf)).toEqual({ left: true, wide: true });
	const stroke = flat.ink.filter(p => p.name === INTO.color);
	expect(stroke.length, "the ink over the picture is drawn once").toBe(1);
}, T);

it("print-picture-left-blocks: a handwriting block and an embedded note under the text keep their left edge and their width beside it", async () => {
	const more = ["~~~handwriting", "![[Inner]]"], strokes = [ON_LINE], inner = { pictures: [{ ...A, id: "in", x: 40, y: 0, width: 50, height: 20 }], strokes: [] };
	const without = await exported(note({ n: 10, more, strokes, inner })), print = await exported(note({ n: 10, more, strokes, inner, pictures: [B] }));
	expectWhole(print.printed, [B], "with a block and an embed");
	const beside = (l: Look) => [...l.others.map(b => [b[0] - l.words[0]![0], b[2]]), ...l.pictures.filter(p => p.name === "50x20").map(p => [p.left - l.words[0]![0], p.right - p.left])]
		.map(b => b.map(v => Math.round(v / zoomOf(l))));
	expect(without.printed.others.length, "premise: the block and the embed stand").toBe(2);
	expect(beside(without.printed).length, "premise: the embed's own picture prints").toBe(3);
	expect(beside(print.printed)).toEqual(beside(without.printed));
}, T);

async function onPhone(o: Note, then?: Picture[]): Promise<Look[]> {
	const phone = await openPage();
	const reads = [await phone.evaluate((x) => (window as unknown as W).phone(x), o)];
	if (then) reads.push(await phone.evaluate((p) => (window as unknown as W).phoneAgain(p, "0.9"), then));
	await phone.close();
	expect(reads.map(l => l.layers.length > 1), "premise: the phone's build cut its strips").toEqual(reads.map(() => true));
	expect(errors).toEqual([]);
	return reads;
}
const rightOf = (l: Look) => l.root[0] + l.root[2];

it("print-picture-left-phone: a phone's export makes the same room, the picture and the ink whole beside the text", async () => {
	const [read] = await onPhone(note({ n: 20, column: 360, pictures: [A, C, D], strokes: [INTO] }));
	expectWhole(read!, [A, C, D], "phone", rightOf(read!));
	expectInk(read!, INTO, "phone");
}, T);

it("print-picture-left-phone-one-page: a phone's export of a canvas note that ink left of the text makes one page has the picture and the ink whole beside the text", async () => {
	const far = { ...INTO, x0: -300 }, [read] = await onPhone(note({ n: 20, column: 360, canvas: true, pictures: [C], strokes: [far] }));
	expectWhole(read!, [C], "phone, one page", rightOf(read!));
	expectInk(read!, far, "phone, one page");
}, T);

it("print-picture-left-phone-built-again: a phone's export built again with the picture gone gives the room back, the ink beside its text", async () => {
	const [first, again] = await onPhone(note({ n: 20, column: 360, pictures: [C], strokes: [ON_LINE, { ...ON_LINE, color: "#00ff00", line: 20 }] }), []);
	expectWhole(first!, [C], "the first build", rightOf(first!));
	expect(again!.pictures, "premise: built again without the picture").toEqual([]);
	expect(Math.abs((again!.words[0]![0] - again!.root[0]) / zoomOf(again!) - PAD), "the text back at the page's padding").toBeLessThanOrEqual(0.6);
	expectInk(again!, ON_LINE, "built again");
}, T);

function expectInkBesideWords(l: Look, x0: number, what: string): void {
	const zoom = zoomOf(l);
	expect(l.pictures, "premise: no picture").toEqual([]);
	expect((l.words[0]![0] - l.root[0]) / zoom, "premise: one page, the text moved right by the ink's reach").toBeGreaterThan(PAD - x0);
	expectInk(l, { ...INTO, x0 }, what);
	expectInk(l, ON_LINE, `${what}, the ink on a line`);
}
for (const x0 of [-300, -40]) {
	const o = () => note({ n: 20, column: 360, canvas: true, strokes: [{ ...INTO, x0 }, ON_LINE] });
	it(`print-ink-left-phone-one-page${x0}: a phone's export of a canvas note with ink left of the text and no picture has the ink whole beside its words`, async () => {
		expectInkBesideWords((await onPhone(o()))[0]!, x0, `phone, ink from ${x0}`);
	}, T);
	it(`print-ink-left-phone-one-page-again${x0}: built a second time, the same export has the ink whole beside its words too`, async () => {
		expectInkBesideWords((await onPhone(o(), []))[1]!, x0, `phone, built again, ink from ${x0}`);
	}, T);
}

it("print-picture-left-screen-again: after the export the note and its ink layer stand where they stood", async () => {
	for (const canvas of [false, true]) {
		const print = await exported(note({ pictures: [C], strokes: [INTO, ON_LINE], canvas }));
		expect(print.before.canvasLeft, "premise: the note's ink layer").not.toBe("");
		expect({ style: print.back.style, left: print.back.canvasLeft, root: print.back.root, words: print.back.words[0] }, canvas ? "canvas note" : "ordinary note")
			.toEqual({ style: print.before.style, left: print.before.canvasLeft, root: print.before.root, words: print.before.words[0] });
	}
}, T);

function layoutOf(e: Exported): string {
	const of = (l: Look) => [`zoom ${l.zoom || "-"} width ${l.width || "-"} left ${l.paddingLeft || "-"} top ${l.paddingTop || "-"} min ${l.minHeight || "-"}`,
		`root ${l.root.join(" ")}`, `first ${l.words[0]!.slice(0, 2).join(" ")}`, `last ${l.words[l.words.length - 1]!.slice(0, 2).join(" ")}`, ...l.layers.map(b => `layer ${b}`)].join("; ");
	return `pages ${e.pages}\nscreen ${of(e.screen)}\nprint ${of(e.printed)}`;
}

const LEFT_INK: Ink = { color: "#ff00ff", x0: -150, x1: 10, y: 12 * 48 + 12 };
const LOW: Picture = { ...RIGHT, id: "low", x: 200, y: 40 * 48 };
const SAME: Record<string, Note> = {
	"ink-left": note({ strokes: [LEFT_INK, ON_LINE] }),
	"ink-only": note({ strokes: [ON_LINE, { color: "#ff0000", x0: 300, x1: 760, y: 20 * 48 }] }),
	"ink-left-with-a-picture-right": note({ strokes: [LEFT_INK], pictures: [RIGHT] }),
	"pictures-right": note({ strokes: [ON_LINE], pictures: [RIGHT, { ...B, x: 100 }] }),
	"picture-behind": note({ strokes: [ON_LINE], pictures: [{ ...D, x: 30 }] }),
	"picture-in-the-padding": note({ strokes: [ON_LINE], pictures: [A] }),
	"picture-at-the-padding": note({ strokes: [ON_LINE], pictures: [{ ...A, x: -PAD }] }),
	"handwriting-block": note({ n: 10, more: ["~~~handwriting"], strokes: [ON_LINE], pictures: [RIGHT] }),
	"embed": note({ n: 10, more: ["![[Inner]]"], strokes: [ON_LINE], pictures: [RIGHT], inner: { pictures: [{ ...A, x: -100, y: 0 }], strokes: [{ color: "#00ff00", x0: 0, x1: 40, y: 12 }] } }),
	"canvas-ink-left": note({ canvas: true, strokes: [LEFT_INK, ON_LINE] }),
	"canvas-ink-only": note({ canvas: true, strokes: [ON_LINE] }),
	"canvas-ink-left-with-a-picture-right": note({ canvas: true, strokes: [LEFT_INK], pictures: [RIGHT] }),
	"canvas-pictures-right": note({ canvas: true, strokes: [ON_LINE], pictures: [RIGHT, { ...D, x: 30 }] }),
	"canvas-picture-far-below": note({ n: 10, canvas: true, strokes: [ON_LINE], pictures: [LOW] }),
	"canvas-picture-a-little-left": note({ canvas: true, strokes: [ON_LINE], pictures: [{ ...A, x: -10 }] }),
	"no-saved-settings": note({ settings: null, strokes: [LEFT_INK], pictures: [RIGHT] }),
	"a5-no-margin": note({ settings: settingsOf("A5", "1"), strokes: [LEFT_INK], pictures: [RIGHT] }),
};
const BEFORE: Record<string, string> = {
	"ink-left": "pages 3\nscreen zoom 0.967539 width 764px left - top - min 682px; root 0 0 739.19 774.03; first 30.95 85.14; last 30.95 2824.95; layer -119.97 85.14 201.23 574.7 of -156 0 208 594\nprint zoom 0.967539 width 764px left - top - min 682px; root 0 0 739.19 774.03; first 30.95 85.14; last 30.95 2846.31; layer -119.98 224.45 201.23 46.44 of -156 144 208 48; layer -119.98 642.39 201.23 17.41 of -156 576 208 18",
	"ink-only": "pages 3\nscreen zoom 0.873759 width 764px left - top - min 1054px; root 0 0 667.55 920.94; first 27.95 76.88; last 27.95 2551.19; layer 27.95 76.89 669.3 844.05 of 0 0 766 966\nprint zoom 0.873759 width 764px left - top - min 1054px; root 0 0 667.55 920.94; first 27.95 76.88; last 27.95 2551.13; layer 27.95 202.69 669.3 41.94 of 0 144 766 48; layer 27.95 873.69 669.3 41.94 of 0 912 766 48; layer 27.95 915.63 669.3 5.23 of 0 960 766 6",
	"ink-left-with-a-picture-right": "pages 3\nscreen zoom 0.724706 width 764px left - top - min 682px; root 0 0 553.67 579.75; first 23.19 63.77; last 23.19 2115.86; layer -89.86 63.77 794.27 430.47 of -156 0 1096 594\nprint zoom 0.724706 width 764px left - top - min 682px; root 0 0 553.67 579.75; first 23.19 63.77; last 23.19 2137.91; layer -89.86 272.45 794.27 34.78 of -156 288 1096 48; layer -89.86 307.23 794.27 34.78 of -156 336 1096 48; layer -89.86 481.14 794.27 13.03 of -156 576 1096 18",
	"pictures-right": "pages 3\nscreen zoom 0.724706 width 764px left - top - min 466px; root 0 0 553.67 579.75; first 23.19 63.77; last 23.19 2115.86; layer 23.19 63.77 681.22 273.94 of 0 0 940 378\nprint zoom 0.724706 width 764px left - top - min 466px; root 0 0 553.67 579.75; first 23.19 63.77; last 23.19 2137.91; layer 23.19 168.11 681.22 34.78 of 0 144 940 48; layer 23.19 237.67 681.22 34.78 of 0 240 940 48; layer 23.19 272.45 681.22 34.78 of 0 288 940 48; layer 23.19 307.23 681.22 30.44 of 0 336 940 42",
	"picture-behind": "pages 3\nscreen zoom 0.967539 width 764px left - top - min 830px; root 0 0 739.19 803.05; first 30.95 85.14; last 30.95 2824.95; layer 30.95 85.14 116.09 717.91 of 0 0 120 742; layer 30.95 85.14 116.09 717.91 of 0 0 120 742\nprint zoom 0.967539 width 764px left - top - min 830px; root 0 0 739.19 803.05; first 30.95 85.14; last 30.95 2846.31; layer 30.95 224.45 116.09 46.44 of 0 144 120 48; layer 30.95 735.27 116.09 46.44 of 0 672 120 48; layer 30.95 735.27 116.09 46.44 of 0 672 120 48; layer 30.95 781.7 116.09 21.28 of 0 720 120 22; layer 30.95 781.7 116.09 21.28 of 0 720 120 22",
	"picture-in-the-padding": "pages 3\nscreen zoom 0.967539 width 764px left - top - min 264px; root 0 0 739.19 774.03; first 30.95 85.14; last 30.95 2824.95; layer 11.59 85.14 96.75 170.28 of -20 0 100 176\nprint zoom 0.967539 width 764px left - top - min 264px; root 0 0 739.19 774.03; first 30.95 85.14; last 30.95 2846.31; layer 11.61 178.02 96.75 46.44 of -20 96 100 48; layer 11.61 224.45 96.75 30.95 of -20 144 100 32",
	"picture-at-the-padding": "pages 3\nscreen zoom 0.967539 width 764px left - top - min 264px; root 0 0 739.19 774.03; first 30.95 85.14; last 30.95 2824.95; layer 0 85.14 96.75 170.28 of -32 0 100 176\nprint zoom 0.967539 width 764px left - top - min 264px; root 0 0 739.19 774.03; first 30.95 85.14; last 30.95 2846.31; layer -0.02 178.02 96.75 46.44 of -32 96 100 48; layer -0.02 224.45 96.75 30.95 of -32 144 100 32",
	"handwriting-block": "pages 1\nscreen zoom 0.724706 width 764px left - top - min 466px; root 0 0 553.67 579.75; first 23.19 63.77; last 23.19 376.8; layer 23.19 63.77 681.22 273.94 of 0 0 940 378\nprint zoom 0.724706 width 764px left - top - min 466px; root 0 0 553.67 579.75; first 23.19 63.77; last 23.19 376.8; layer 23.19 168.11 681.22 34.78 of 0 144 940 48; layer 23.19 272.45 681.22 34.78 of 0 288 940 48; layer 23.19 307.23 681.22 30.44 of 0 336 940 42",
	"embed": "pages 1\nscreen zoom 0.724706 width 764px left - top - min 466px; root 0 0 553.67 579.75; first 23.19 63.77; last 23.19 411.58; layer -31.89 411.58 105.8 57.97 of -100 0 146 80; layer 23.19 63.77 681.22 273.94 of 0 0 940 378\nprint zoom 0.724706 width 764px left - top - min 466px; root 0 0 553.67 579.75; first 23.19 63.77; last 23.19 411.58; layer 23.19 168.11 681.22 34.78 of 0 144 940 48; layer 23.19 272.45 681.22 34.78 of 0 288 940 48; layer 23.19 307.23 681.22 30.44 of 0 336 940 42; layer -31.89 411.58 105.8 57.97 of -100 0 146 80",
	"canvas-ink-left": "pages 1\nscreen zoom 0.332609 width 920px left 188px top - min 682px; root 0 0 306 266.08; first 62.52 29.25; last 62.52 970.48; layer 10.63 29.27 69.17 197.56 of -156 0 208 594\nprint zoom 0.332609 width 920px left 188px top - min 682px; root 0 0 306 266.08; first 62.52 29.25; last 62.52 970.48; layer 10.63 77.11 69.17 15.95 of -156 144 208 48; layer 10.63 220.69 69.17 5.98 of -156 576 208 18",
	"canvas-ink-only": "pages 3\nscreen zoom 0.967539 width 764px left - top - min 250px; root 0 0 739.19 774.03; first 30.95 85.14; last 30.95 2824.95; layer 30.95 85.14 50.3 156.73 of 0 0 52 162\nprint zoom 0.967539 width 764px left - top - min 250px; root 0 0 739.19 774.03; first 30.95 85.14; last 30.95 2846.31; layer 30.95 224.45 50.3 17.41 of 0 144 52 18",
	"canvas-ink-left-with-a-picture-right": "pages 1\nscreen zoom 0.332609 width 920px left 188px top - min 682px; root 0 0 306 266.08; first 62.52 29.25; last 62.52 970.48; layer 10.63 29.27 364.53 197.56 of -156 0 1096 594\nprint zoom 0.332609 width 920px left 188px top - min 682px; root 0 0 306 266.08; first 62.52 29.25; last 62.52 970.48; layer 10.63 124.97 364.53 15.95 of -156 288 1096 48; layer 10.63 140.92 364.53 15.95 of -156 336 1096 48; layer 10.63 220.69 364.53 5.98 of -156 576 1096 18",
	"canvas-pictures-right": "pages 3\nscreen zoom 0.724706 width 764px left - top - min 830px; root 0 0 553.67 601.5; first 23.19 63.77; last 23.19 2115.86; layer 23.19 63.77 681.22 537.72 of 0 0 940 742; layer 23.19 63.77 681.22 537.72 of 0 0 940 742\nprint zoom 0.724706 width 764px left - top - min 830px; root 0 0 553.67 601.5; first 23.19 63.77; last 23.19 2137.91; layer 23.19 168.11 681.22 34.78 of 0 144 940 48; layer 23.19 272.45 681.22 34.78 of 0 288 940 48; layer 23.19 307.23 681.22 34.78 of 0 336 940 48; layer 23.19 550.7 681.22 34.78 of 0 672 940 48; layer 23.19 550.7 681.22 34.78 of 0 672 940 48; layer 23.19 585.48 681.22 15.94 of 0 720 940 22; layer 23.19 585.48 681.22 15.94 of 0 720 940 22",
	"canvas-picture-far-below": "pages 1\nscreen zoom 0.463198 width 764px left - top - min 2098px; root 0 0 353.88 971.78; first 14.81 40.75; last 14.81 240.72; layer 14.81 40.75 231.59 931.02 of 0 0 500 2010\nprint zoom 0.463198 width 764px left - top - min 2098px; root 0 0 353.88 971.78; first 14.81 40.75; last 14.81 240.72; layer 14.81 107.41 231.59 22.22 of 0 144 500 48; layer 14.81 240.72 231.59 730.92 of 0 432 500 1578",
	"canvas-picture-a-little-left": "pages 3\nscreen zoom 0.967539 width 764px left - top - min 264px; root 0 0 739.19 774.03; first 30.95 85.14; last 30.95 2824.95; layer 21.27 85.14 96.75 170.28 of -10 0 100 176\nprint zoom 0.967539 width 764px left - top - min 264px; root 0 0 739.19 774.03; first 30.95 85.14; last 30.95 2846.31; layer 21.28 178.02 96.75 46.44 of -10 96 100 48; layer 21.28 224.45 96.75 30.95 of -10 144 100 32",
	"no-saved-settings": "pages 3\nscreen zoom - width 764px left - top - min 682px; root 0 0 764 800; first 32 88; last 32 2920; layer -124 88 1096 594 of -156 0 1096 594\nprint zoom 0.952941 width 764px left - top - min 682px; root 0 0 728.05 762.34; first 30.48 83.84; last 30.48 2800.67; layer -118.17 358.25 1044.42 45.73 of -156 288 1096 48; layer -118.17 403.98 1044.42 45.73 of -156 336 1096 48; layer -118.17 632.66 1044.42 17.14 of -156 576 1096 18",
	"a5-no-margin": "pages 3\nscreen zoom 0.548706 width 764px left - top - min 682px; root 0 0 419.2 438.95; first 17.55 48.27; last 17.55 1601.63; layer -68.05 48.28 601.38 325.92 of -156 0 1096 594\nprint zoom 0.548706 width 764px left - top - min 682px; root 0 0 419.2 438.95; first 17.55 48.27; last 17.55 1616.33; layer -68.06 206.23 601.38 26.33 of -156 288 1096 48; layer -68.06 232.56 601.38 26.33 of -156 336 1096 48; layer -68.06 364.2 601.38 9.88 of -156 576 1096 18",
};

for (const [name, o] of Object.entries(SAME)) {
	it(`print-as-before-${name}: the pages, the zoom, the page's box and every layer's are the ones before`, async () => {
		const got = layoutOf(await exported(o));
		console.log("PICTURE LEFT BEFORE", JSON.stringify({ [name]: got }));
		expect(got).toBe(BEFORE[name]);
	}, T);
}
