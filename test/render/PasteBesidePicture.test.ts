import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import type { Page } from "playwright";
import { fileURLToPath } from "node:url";
import { launch, stylesCss, type Browser } from "./harness";
import type { PasteReport } from "./pasteBesidePicturePage";

let browser: Browser, page: Page;
const errors: string[] = [];

beforeAll(async () => {
	const out = await build({
		entryPoints: [fileURLToPath(new URL("./pasteBesidePicturePage.ts", import.meta.url))],
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("./mouseUndoObsidianStub.ts", import.meta.url)) },
	});
	browser = await launch();
	page = await browser.newPage({ viewport: { width: 700, height: 540 } });
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
	await page.setContent("<!doctype html><body></body>");
	await page.addStyleTag({ content: stylesCss() });
	await page.addScriptTag({ content: out.outputFiles[0]!.text });
}, 180_000);
afterAll(async () => { await browser?.close(); });

async function paste(text: string, html: string): Promise<[string, string]> {
	const r = await page.evaluate(([t, h]) =>
		(window as unknown as { pasteBesidePicture(text: string, html: string): PasteReport }).pasteBesidePicture(t!, h!), [text, html]);
	expect([r.clipboard, r.before], "premise: the clipboard holds all of it, and the pen wrote last").toEqual([{ text, html, pictures: 1 }, "writing"]);
	expect(errors).toEqual([]);
	return [r.goesTo, r.after];
}

const office = (body: string) => `<html xmlns:o="urn:schemas-microsoft-com:office:office">\n<head>\n<style>\n<!--td {padding: 0px;}-->\n</style>\n</head>\n` +
	`<body>\n<!--StartFragment-->${body}<!--EndFragment-->\n</body>\n</html>`;
const CLIP = "file:///D:/Temp/msohtmlclip1/01/clip_image001.png";

it.each([
	["cells copied from Excel", "a\tb\n1\t2\n", office("<table border=0><tr><td>a</td><td>b</td></tr><tr><td>1</td><td>2</td></tr></table>")],
	["one Excel cell that holds a picture's name", "cat.png\n", office("<table border=0><tr><td>cat.png</td></tr></table>")],
	["a sentence from Word on a Mac", "Water the plants on Monday", office("<p class=MsoNormal>Water the plants on Monday<o:p></o:p></p>")],
	["words with a picture between them", "Before\nAfter", office(`<p>Before</p><p><img src="${CLIP}"></p><p>After</p>`)],
])("%s, after a stroke: a text paste, Obsidian's own, and typing", async (_name, text, html) => {
	expect(await paste(text, html)).toEqual(["Obsidian", "typing"]);
});

const ALT = "Machine generated alternative text: a bill for two cats";
it.each([
	["a picture copied in Chrome", "", "<meta charset='utf-8'><img src=\"https://example.com/cat\" alt=\"a cat on a table\"/>"],
	["a picture beside its address", "https://example.com/cat?size=3", "<img src=\"https://example.com/cat?size=3\">"],
	["a picture whose alternative text holds a >", "", "<img alt=\"cats > dogs, by far\" src=\"https://example.com/cat\">"],
	["a picture with a style sheet and a script beside it", "", "<body><style>p { margin: 0; }</style><script>let cat = 1;</script><p>&nbsp;<img src=\"https://example.com/cat\"></p></body>"],
	["A: a picture from OneNote with alternative text", ALT, office(`<p style='margin:0in'><img src="${CLIP}" width=320 height=200 alt="${ALT}"></p>`)],
	["B: a picture from Word with text wrapped round it", "", office(`<table cellpadding=0 cellspacing=0 align=left><tr><td width=12 height=5></td></tr><tr><td></td><td><img width=320 height=200 src="${CLIP}"></td></tr></table><br clear=ALL>`)],
	["C: a picture copied in Firefox with a blob: address", "blob:https://example.com/0a1b2c3d-0001", "<img src=\"blob:https://example.com/0a1b2c3d-0001\">"],
	["D: a picture from Notes on an iPad, with the sign for a picture", "\uFFFC", "<p><span>\uFFFC</span><img src=\"file:///cat.png\"></p>"],
])("CONTROL (green at base): %s, after a stroke: a picture on the page, and still writing", async (_name, text, html) => {
	expect(await paste(text, html)).toEqual(["page", "writing"]);
});
