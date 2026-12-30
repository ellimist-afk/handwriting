import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";

declare const process: { env: Record<string, string | undefined> };
const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const utf8 = (b: Uint8Array) => new TextDecoder("utf-8").decode(b);
const ASAR = process.env.HW_OBSIDIAN_ASAR ?? "";
const HAVE_ASAR = ASAR !== "" && existsSync(ASAR);
if (!HAVE_ASAR) console.log("READING-PICTURE-KINDS SKIP: HW_OBSIDIAN_ASAR is unset or missing; every cell in this file is skipped");
const itA = (HAVE_ASAR ? it : it.skip) as typeof it;
const T = 120_000;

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
import { attachEmbedInkOnceReady, initEmbedInkAttachments, initEmbedInkColumnWidth, initEmbedInkRefresh, placeStrokes, teardownEmbedInk } from "../../src/inline/EmbedInk";
import { initEmbedInkPrintCanvas } from "../../src/inline/EmbedInkPrint";
import { provideImages } from "../../src/images/NoteImageExport";
import { installObsidianDom } from "./obsidianDom";

installObsidianDom();
const proto = HTMLElement.prototype;
proto.setCssStyles ??= function (s) { for (const k of Object.keys(s)) this.style[k] = s[k]; };
SVGElement.prototype.setCssStyles ??= proto.setCssStyles;
window.createDiv ??= () => document.createElement("div");
const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const r2 = v => Math.round(v * 100) / 100;
const mk = (tag, cls, parent) => { const e = parent.appendChild(document.createElement(tag)); e.className = cls; return e; };

window.runKind = async (o) => {
	teardownEmbedInk();
	document.body.replaceChildren();
	document.body.className = "theme-light";
	initEmbedInkColumnWidth(() => o.column);
	initEmbedInkPrintCanvas(null);
	initEmbedInkRefresh(() => []);
	initEmbedInkAttachments(() => []);
	const ed = mk("div", "markdown-source-view cm-s-obsidian mod-cm6 is-live-preview is-readable-line-width", document.body);
	ed.style.width = o.column + "px";
	const content = mk("div", "cm-content cm-lineWrapping", mk("div", "cm-contentContainer", mk("div", "cm-sizer", mk("div", "cm-scroller", mk("div", "cm-editor", ed)))));
	content.innerHTML = o.editor;
	const rows = Array.from(content.children);
	const top0 = rows[0].getBoundingClientRect().top;
	const editorTop = new Map(rows.map((r, k) => [o.editorLines[k], r2(r.getBoundingClientRect().top - top0)]));
	const editorRows = rows.map(r => r2(r.getBoundingClientRect().height));
	const lastLine = o.blocks[o.blocks.length - 1][0];
	const pictures = [
		{ id: "first", x: 520, y: editorTop.get(0), width: 40, height: 10, z: 0 },
		{ id: "last", x: 520, y: editorTop.get(lastLine), width: 40, height: 10, z: 1 },
	];
	provideImages({ images: () => pictures, byPath: new Map() }, {}, () => {});
	const view = mk("div", "markdown-preview-view markdown-rendered is-readable-line-width", document.body);
	view.style.width = o.column + "px";
	const sizer = mk("div", "markdown-preview-sizer markdown-preview-section", view);
	const pusher = mk("div", "markdown-preview-pusher", sizer);
	pusher.style.width = "1px";
	pusher.style.height = "0.1px";
	sizer.insertAdjacentHTML("beforeend", o.reading);
	const sections = Array.from(sizer.children).slice(1);
	await frame();
	sections.forEach((s, k) => attachEmbedInkOnceReady(s, view, o.path, () => [], undefined, false, {
		section: () => ({ text: o.text, lineStart: o.blocks[k][0], lineEnd: o.blocks[k][1] }), cached: () => null }));
	await frame(); await frame();
	const placed = placeStrokes(view, [], undefined, 1, o.path);
	const shown = id => placed.images?.find(i => i.id === id)?.y ?? null;
	const viewTop = s => s.getBoundingClientRect().top;
	const first = shown("first"), last = shown("last");
	const out = {
		editorTop: Object.fromEntries(editorTop), editorRows,
		viewHeights: sections.map(s => r2(s.offsetHeight)),
		viewGap: r2(viewTop(sections[sections.length - 1]) - viewTop(sections[0])),
		first, last,
		offset: first === null || last === null ? null : r2((last - first) - (viewTop(sections[sections.length - 1]) - viewTop(sections[0]))),
	};
	teardownEmbedInk();
	document.body.replaceChildren();
	return out;
};
`;

type Read = { editorTop: Record<string, number>; editorRows: number[]; viewHeights: number[]; viewGap: number; first: number | null; last: number | null; offset: number | null };
type W = Window & { runKind(o: unknown): Promise<Read> };

const CM_BASE = ".cm-editor{position:relative;display:flex;flex-direction:column}.cm-scroller{display:flex;align-items:flex-start;overflow:auto}" +
	".cm-content{display:block;flex-grow:2;flex-shrink:0;box-sizing:border-box;white-space:pre}.cm-lineWrapping{white-space:pre-wrap;overflow-wrap:anywhere}.cm-line{display:block}";

const FIRST = "The first paragraph.", LAST = "The last paragraph.";
const line = (cls: string, html: string) => `<div class="${cls ? cls + " " : ""}cm-line">${html}</div>`;
const BLANK = line("", "<br>");
const CALLOUT = `<div class="callout" data-callout-metadata="" data-callout-fold="" data-callout="note"><div class="callout-title" dir="auto"><div class="callout-icon"><svg class="svg-icon lucide-pencil" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"></svg></div><div class="callout-title-inner">A callout</div></div><div class="callout-content"><p dir="auto">Its first line.<br>Its second line.</p></div></div>`;
const CELLS = (cell: (t: string) => string) => `<thead><tr><th>${cell("Month")}</th><th>${cell("Rain")}</th></tr></thead><tbody><tr><td>${cell("June")}</td><td>${cell("12")}</td></tr></tbody>`;

interface Kind {
	source: string[];
	editor: string[];
	reading: string;
}

const KINDS: Record<string, Kind> = {
	paragraph: { source: ["A middle paragraph."], editor: [line("", "A middle paragraph.")], reading: `<div class="el-p"><p dir="auto">A middle paragraph.</p></div>` },
	heading: {
		source: ["## A heading"],
		editor: [line("HyperMD-header HyperMD-header-2", `<span class="cm-header cm-header-2">A heading</span>`)],
		reading: `<div class="el-h2"><h2 data-heading="A heading" dir="auto">A heading</h2></div>`,
	},
	callout: {
		source: ["> [!note] A callout", "> Its first line.", "> Its second line."],
		editor: [`<div class="cm-preview-code-block cm-embed-block markdown-rendered cm-callout" contenteditable="false">${CALLOUT}</div>`],
		reading: `<div class="el-div">${CALLOUT}</div>`,
	},
	table: {
		source: ["| Month | Rain |", "| --- | --- |", "| June | 12 |"],
		editor: [`<div class="cm-embed-block cm-table-widget markdown-rendered" contenteditable="false"><div class="table-wrapper"><table class="table-editor">${CELLS((t) => `<div class="table-cell-wrapper">${t}</div>`)}</table></div></div>`],
		reading: `<div class="el-table"><table>${CELLS((t) => t)}</table></div>`,
	},
	code: {
		source: ["```js", "let a = 1;", "let b = 2;", "```"],
		editor: [
			line("HyperMD-codeblock HyperMD-codeblock-begin HyperMD-codeblock-begin-bg HyperMD-codeblock-bg", `<span class="cm-formatting cm-formatting-code-block cm-hmd-codeblock">\`\`\`js</span>`),
			line("HyperMD-codeblock HyperMD-codeblock-bg", `<span class="cm-hmd-codeblock">let a = 1;</span>`),
			line("HyperMD-codeblock HyperMD-codeblock-bg", `<span class="cm-hmd-codeblock">let b = 2;</span>`),
			line("HyperMD-codeblock HyperMD-codeblock-bg HyperMD-codeblock-end HyperMD-codeblock-end-bg", `<span class="cm-formatting cm-formatting-code-block cm-hmd-codeblock">\`\`\`</span>`),
		],
		reading: `<div class="el-pre"><pre class="language-js"><code class="language-js is-loaded">let a = 1;\nlet b = 2;\n</code><button class="copy-code-button">Copy</button></pre></div>`,
	},
};

const BOUND: Record<string, number> = { paragraph: 0, heading: 16, callout: 0, table: 32, code: 12 };
const SUBPIXEL = 0.5;

function noteOf(kind: Kind) {
	const source = [FIRST, "", ...kind.source, "", LAST, ""];
	const at = 2, end = at + kind.source.length - 1, last = end + 2;
	const editor = [line("", FIRST), BLANK, ...kind.editor, BLANK, line("", LAST)];
	const editorLines = [0, 1, ...(kind.editor.length === 1 ? [at] : kind.source.map((_, k) => at + k)), end + 1, last];
	const reading = `<div class="el-p"><p dir="auto">${FIRST}</p></div>${kind.reading}<div class="el-p"><p dir="auto">${LAST}</p></div>`;
	return { text: source.join("\n"), editor: editor.join(""), editorLines, reading, blocks: [[0, 0], [at, end], [last, last]] };
}

let browser: Browser;
let page: Page;
const errors: string[] = [];

beforeAll(async () => {
	if (!HAVE_ASAR) return;
	const b = await build({ stdin: { contents: PAGE, resolveDir: here("."), loader: "ts", sourcefile: "readingPictureKindsPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", alias: { obsidian: here("../obsidian-stub.ts") } });
	browser = await chromium.launch({ headless: true });
	page = await browser.newPage({ viewport: { width: 785, height: 1025 } });
	page.on("pageerror", e => errors.push(e.message));
	await page.setContent("<!doctype html><html><head></head><body></body></html>");
	await page.addStyleTag({ content: utf8(asarFile(new Uint8Array(readFileSync(ASAR)), "app.css")) });
	await page.addStyleTag({ content: CM_BASE });
	await page.addStyleTag({ content: readFileSync(here("../../styles.css"), "utf8") });
	await page.addScriptTag({ content: b.outputFiles[0]!.text });
}, T);
afterAll(async () => { await browser?.close(); });

for (const name of Object.keys(KINDS)) {
	itA(`picture-under-a-${name}: the picture beside the paragraph under the ${name} is within its measured bound of it`, async () => {
		const note = noteOf(KINDS[name]!);
		const read = await page.evaluate((o) => (window as unknown as W).runKind(o), { path: `${name}.md`, column: 700, ...note });
		console.log(`READING PICTURE KIND ${name}`, JSON.stringify(read));
		expect({ first: read.first !== null, last: read.last !== null, rows: read.editorRows.every((h) => h > 0) }, "premise: both pictures placed, every editor row laid out")
			.toEqual({ first: true, last: true, rows: true });
		expect(Math.abs(read.offset!), `${name}: offset ${read.offset}, bound ${BOUND[name]}`).toBeLessThanOrEqual(BOUND[name]! + SUBPIXEL);
		expect(errors).toEqual([]);
	}, T);
}
