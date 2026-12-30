import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { decodePng } from "./pngInk";

const OBSIDIAN_CSS = `
* {
  box-sizing: border-box;
}
body {
  --file-line-width: 700px;
  --file-folding-offset: 24px;
  --file-margins: var(--file-margins-y) var(--file-margins-x);
  --file-margins-x: var(--size-4-8);
  --file-margins-y: var(--size-4-8);
}
body { --p-spacing: 1rem; --line-height-normal: 1.5; --size-4-8: 32px; --font-text-size: 16px; --embed-max-height: 4000px; }
.markdown-preview-view {
  font-size: var(--font-text-size);
  font-family: var(--font-text);
  line-height: var(--line-height-normal);
  width: 100%;
  height: 100%;
  padding: var(--file-margins);
  position: relative;
  overflow-y: auto;
  overflow-wrap: break-word;
  color: var(--text-normal);
  user-select: text;
  -webkit-user-select: text;
  scrollbar-gutter: stable;
}
.markdown-rendered > :first-child {
  margin-top: 0;
}
.markdown-rendered > :last-child {
  margin-bottom: 0;
}
.markdown-rendered p {
  margin-block-start: var(--p-spacing);
  margin-block-end: var(--p-spacing);
  unicode-bidi: plaintext;
}
.markdown-preview-view .markdown-embed .markdown-preview-view {
  --file-folding-offset: 0px;
  height: 100%;
  padding: 0;
}
.markdown-embed,
.file-embed {
  position: relative;
}
.markdown-embed-content {
  height: 100%;
}
.markdown-embed .markdown-preview-view {
  padding: 0;
}
.internal-embed:not(.image-embed) {
  display: block;
}
.inline-embed > .markdown-embed-content {
  height: fit-content;
  max-height: var(--embed-max-height);
  overflow: auto;
}
html,
body {
  padding-top: 0 !important;
  overflow: auto !important;
  height: auto !important;
  contain: initial !important;
}
.print .markdown-preview-view {
  -webkit-print-color-adjust: exact;
  color: initial;
  height: unset !important;
}
.print .markdown-preview-view .markdown-embed-content {
  max-height: none;
  overflow: visible;
}
`;

const PAGE = `
import { attachEmbedInkOnceReady, initEmbedInkRefresh, teardownEmbedInk } from "../../src/inline/EmbedInk";
import { aboveOf, lineKey, newAboveRun } from "../../src/inline/LineAnchor";
import { installObsidianDom } from "./obsidianDom";

installObsidianDom();
const proto = HTMLElement.prototype;
proto.setCssStyles ??= function (s) { for (const k of Object.keys(s)) this.style[k] = s[k]; };
window.createDiv ??= () => document.createElement("div");

const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const r2 = v => Math.round(v * 100) / 100;

const NOTE = ["---", "tags: organic", "---", "", "", "", "", "", "", "", "", "", "",
	"Sn1 - the stability of the carbocation decides the rate", "Sn2 - more alkyl groups make it slower", "", ""];
const TEXT = NOTE.join("\\n");
const EDITOR_LINE = 24;
const editorTop = line => (line - 4) * EDITOR_LINE;

function atPlace(id, color, y) {
	const pad = 4;
	const points = Array.from({ length: 16 }, (_, j) => ({ x: 40 + j * 8, y, pressure: 0.5, t: j * 9 }));
	const bbox = { x: 40 - pad, y: y - pad, width: 120 + 2 * pad, height: 2 * pad };
	return { id, tool: "pen", color, width: 3, createdAt: 0, points, bbox };
}
function stroke(id, color, line) {
	const s = atPlace(id, color, editorTop(line) + 10);
	s.lineAnchor = { line, top: editorTop(line), y: s.bbox.y, key: lineKey(NOTE[line - 1]), width: 668, fontPx: 16,
		above: aboveOf(newAboveRun(), line, k => lineKey(NOTE[k - 1])) };
	return s;
}

let open = null;

window.embedClip = async (print, mode) => {
	teardownEmbedInk();
	document.body.replaceChildren();
	document.body.className = "theme-light";
	const outer = document.body.appendChild(document.createElement("div"));
	if (print) outer.className = "print";
	const host = outer.appendChild(document.createElement("div")); host.className = "markdown-preview-view markdown-rendered";
	for (let i = 1; i <= 4; i++) { const d = host.appendChild(document.createElement("div")); d.innerHTML = "<p>Host line " + i + " typed above the embed.</p>"; }
	const wrap = host.appendChild(document.createElement("div"));
	const embed = wrap.appendChild(document.createElement("span")); embed.className = "internal-embed markdown-embed inline-embed is-loaded"; embed.setAttribute("src", "Organic");
	const content = embed.appendChild(document.createElement("div")); content.className = "markdown-embed-content";
	const view = content.appendChild(document.createElement("div")); view.className = "markdown-preview-view markdown-rendered";
	const sections = [];
	for (const line of [13, 14]) {
		const el = view.appendChild(document.createElement("div")); el.innerHTML = "<p>" + NOTE[line] + "</p>";
		sections.push({ el, lineStart: line, lineEnd: line });
	}
	await frame();
	const strokes = [atPlace("above", "#ff00ff", -182), stroke("inside", "#0000ff", 15)];
	initEmbedInkRefresh(() => strokes);
	for (const s of sections) {
		attachEmbedInkOnceReady(s.el, view, "Organic.md", () => strokes, undefined, false, {
			section: () => ({ text: TEXT, lineStart: s.lineStart, lineEnd: s.lineEnd }),
			cached: () => null,
		});
	}
	await frame(); await frame();
	if (mode === "svg") { window.dispatchEvent(new Event("beforeprint")); await frame(); await frame(); }
	open = { mode };
	const layer = content.querySelector(mode === "svg" ? ":scope > svg.handwriting-embed-ink" : ":scope > canvas.handwriting-embed-ink");
	if (!layer) return { error: "no " + mode + " layer on the embed root" };
	const lr = layer.getBoundingClientRect(), cr = content.getBoundingClientRect(), hr = host.getBoundingClientRect();
	const lastHost = host.children[3].getBoundingClientRect();
	const firstEmbed = sections[0].el.getBoundingClientRect();
	return {
		layerTop: r2(lr.top), embedTop: r2(cr.top), embedBottom: r2(cr.bottom), hostTop: r2(hr.top), lastHostLineBottom: r2(lastHost.bottom),
		firstEmbedBlockTop: r2(firstEmbed.top),
		embedOverflowY: getComputedStyle(content).overflowY, embedOverflowX: getComputedStyle(content).overflowX,
		hostOverflowY: getComputedStyle(host).overflowY, hostOverflowX: getComputedStyle(host).overflowX,
		above: { x: Math.floor(cr.left), y: Math.floor(hr.top), width: Math.ceil(cr.width), height: Math.max(1, Math.floor(cr.top - hr.top) - 1) },
		inside: { x: Math.floor(cr.left), y: Math.ceil(cr.top), width: Math.ceil(cr.width), height: Math.max(1, Math.floor(cr.height)) },
	};
};

window.embedClipEnd = async () => {
	if (open && open.mode === "svg") { window.dispatchEvent(new Event("afterprint")); await frame(); }
	open = null;
};
`;

let browser: Browser;
let page: Page;
const errors: string[] = [];
beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "exportEmbedInkClipPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) } });
	browser = await chromium.launch({ headless: true });
	page = await browser.newPage({ viewport: { width: 816, height: 1056 } });
	page.on("pageerror", error => errors.push(error.message));
	await page.setContent("<!doctype html><html><body></body></html>");
	await page.addStyleTag({ content: OBSIDIAN_CSS });
	await page.addStyleTag({ content: readFileSync(fileURLToPath(new URL("../../styles.css", import.meta.url)), "utf8") });
	await page.addScriptTag({ content: b.outputFiles[0]!.text });
});
afterAll(async () => { await browser?.close(); });

type Box = { x: number; y: number; width: number; height: number };

async function rowsOf(box: Box, colour: "magenta" | "blue"): Promise<number> {
	const d = decodePng(await page.screenshot({ clip: box }));
	let rows = 0;
	for (let y = 0; y < d.height; y++) {
		for (let x = 0; x < d.width; x++) {
			const o = (y * d.width + x) * d.channels;
			const r = d.px[o]!, g = d.px[o + 1]!, b = d.px[o + 2]!;
			const hit = colour === "magenta" ? r >= 200 && g <= 100 && b >= 200 : r <= 100 && g <= 100 && b >= 200;
			if (hit) { rows++; break; }
		}
	}
	return rows;
}

async function run(print: boolean, mode: "canvas" | "svg") {
	const r = await page.evaluate(([p, m]) => (window as any).embedClip(p, m), [print, mode] as const);
	const counts = r.error ? null : { magentaAbove: await rowsOf(r.above, "magenta"), blueInside: await rowsOf(r.inside, "blue") };
	await page.evaluate(() => (window as any).embedClipEnd());
	return { ...r, ...counts };
}

const PRINT_CASES: Array<[string, "canvas" | "svg"]> = [
	["export, canvas, no print event", "canvas"],
	["export, vector print layer", "svg"],
];

it.each(PRINT_CASES)("%s: the embedded note's ink above its first line is cut at the embed's box, its ink inside still prints", async (name, mode) => {
	const r = await run(true, mode);
	console.log("EXPORT-EMBED-INK-CLIP", name, JSON.stringify(r));
	expect(r.error, "the page built and painted a layer on the embed root").toBeUndefined();
	expect(r.layerTop, "the anchored ink is placed above the embed box").toBeLessThan(r.embedTop - 100);
	expect(r.layerTop, "and over the host's typed lines").toBeLessThan(r.lastHostLineBottom);
	expect(r.magentaAbove, "rows of the embedded note's ink painted above the embed box, over the host's text").toBe(0);
	expect(r.blueInside, "rows of the embedded note's ink painted inside the embed box").toBeGreaterThan(0);
	expect([r.embedOverflowY, r.embedOverflowX]).toEqual(["clip", "visible"]);
	expect([r.hostOverflowY, r.hostOverflowX]).toEqual(["auto", "auto"]);
	expect(errors).toEqual([]);
});

it("the live embed (no print wrapper) is unchanged: Obsidian's box clips the ink above, the ink inside shows", async () => {
	const r = await run(false, "canvas");
	console.log("EXPORT-EMBED-INK-CLIP live embed", JSON.stringify(r));
	expect(r.error).toBeUndefined();
	expect(r.layerTop, "the same placement as the export").toBeLessThan(r.embedTop - 100);
	expect(r.magentaAbove).toBe(0);
	expect(r.blueInside).toBeGreaterThan(0);
	expect([r.embedOverflowY, r.embedOverflowX]).toEqual(["auto", "auto"]);
	expect(errors).toEqual([]);
});
