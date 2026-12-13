/**
 * A PDF text highlight's band sits on the printed glyphs.
 *
 * probe-text.pdf (Helvetica 14 pt, twelve lines "L01 .." to "L12 ..") rendered by Obsidian's own pdf.js
 * from the asar at the viewer's scales 1 and 1.5 (css px, 4/3 per point). For each line, the band the highlight writes
 * (fontItemBox through the page viewport, then fitLineToFont on that line) against the line's dark pixels on the
 * rendered page: top and bottom each within 1 px. The text item's height in place of the font's ascent and descent is
 * 4 to 8 px off and fails this.
 * Env: HW_OBSIDIAN_ASAR (required; the cell skips without it).
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";

declare module "node:fs" { export function readFileSync(path: string): Uint8Array; }
declare const process: { env: Record<string, string | undefined> };
const utf8 = (b: Uint8Array) => new TextDecoder("utf-8").decode(b);

const ASAR = process.env.HW_OBSIDIAN_ASAR ?? "";
const HAVE_ASAR = ASAR !== "" && existsSync(ASAR);
if (!HAVE_ASAR) console.log("PDF-TEXT-LINE-BOX SKIP: HW_OBSIDIAN_ASAR is unset or missing; the cell is skipped");
const itA = (HAVE_ASAR ? it : it.skip) as typeof it;
const T = 120_000;
const FIXTURE = fileURLToPath(new URL("./fixtures/pdf-probe-text.pdf", import.meta.url));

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

const LINES_ENTRY = `
import { fitLineToFont, fontItemBox } from "../../src/pdf/PdfTextLines";
(window as unknown as { lines: unknown }).lines = { fitLineToFont, fontItemBox };
`;

const PROBE_JS = `
import * as pdfjs from "/pdf.min.mjs";
pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
window.measure = async (viewerScale) => {
	const L = window.lines;
	const doc = await pdfjs.getDocument({ url: "/probe-text.pdf" }).promise;
	const page = await doc.getPage(1);
	const vp = page.getViewport({ scale: viewerScale * 4 / 3 });
	const canvas = document.createElement("canvas");
	canvas.width = Math.round(vp.width);
	canvas.height = Math.round(vp.height);
	document.body.append(canvas);
	const ctx = canvas.getContext("2d", { willReadFrequently: true });
	await page.render({ canvasContext: ctx, viewport: vp }).promise;
	const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
	const dark = (x, y) => { const i = (y * img.width + x) * 4; return img.data[i + 3] > 40 && (img.data[i] + img.data[i + 1] + img.data[i + 2]) / 3 < 140; };
	const inkBox = (x0, y0, x1, y1) => {
		x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0)); x1 = Math.min(img.width - 1, Math.ceil(x1)); y1 = Math.min(img.height - 1, Math.ceil(y1));
		let t = Infinity, b = -Infinity;
		for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (dark(x, y)) { if (y < t) t = y; if (y + 1 > b) b = y + 1; }
		return t === Infinity ? null : { t, b };
	};
	const tc = await page.getTextContent();
	const toView = (x, y) => vp.convertToViewportPoint(x, y);
	const items = tc.items.filter((it) => typeof it.str === "string" && /^L\\d\\d /.test(it.str));
	const fontBoxes = items.map((it) => L.fontItemBox(it, tc.styles[it.fontName], toView, vp.scale)).filter(Boolean);
	const out = [];
	for (const it of items) {
		const box = L.fontItemBox(it, tc.styles[it.fontName], toView, vp.scale);
		if (!box) { out.push({ str: it.str, error: "no font box", style: tc.styles[it.fontName] }); continue; }
		const h = box.bottom - box.top;
		const glyph = inkBox(box.left, box.top - 0.3 * h, box.right, box.bottom + 0.3 * h);
		if (!glyph) { out.push({ str: it.str, error: "no ink under the item" }); continue; }
		const line = { left: box.left, top: glyph.t, right: box.right, bottom: glyph.b };
		const band = L.fitLineToFont(line, fontBoxes);
		out.push({ str: it.str.slice(0, 3), glyphTop: glyph.t, glyphBottom: glyph.b, bandTop: band.top, bandBottom: band.bottom });
	}
	canvas.remove();
	return out;
};
window.ready = true;
`;

let browser: Browser;
let page: Page;
const errors: string[] = [];

beforeAll(async () => {
	if (!HAVE_ASAR) return;
	const asar = readFileSync(ASAR);
	const bundled = await build({
		stdin: { contents: LINES_ENTRY, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "pdfTextLineBoxEntry.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) },
	});
	const files: Record<string, { contentType: string; body: string }> = {
		"/pdf.min.mjs": { contentType: "text/javascript", body: utf8(asarFile(asar, "lib/pdfjs/pdf.min.mjs")) },
		"/pdf.worker.min.mjs": { contentType: "text/javascript", body: utf8(asarFile(asar, "lib/pdfjs/pdf.worker.min.mjs")) },
		"/probe.html": {
			contentType: "text/html",
			body: `<!doctype html><html><body><script>window.activeWindow=window;window.activeDocument=document;</script><script>${bundled.outputFiles[0]!.text}</script><script type="module">${PROBE_JS}</script></body></html>`,
		},
	};
	browser = await chromium.launch({ headless: true });
	page = await browser.newPage({ deviceScaleFactor: 1 });
	page.on("pageerror", (e) => errors.push(e.message));
	await page.route("http://probe.test/**", (route) => {
		const path = new URL(route.request().url()).pathname;
		if (path === "/probe-text.pdf") return route.fulfill({ status: 200, contentType: "application/pdf", path: FIXTURE });
		const f = files[path];
		return f ? route.fulfill({ status: 200, contentType: f.contentType, body: f.body }) : route.fulfill({ status: 404 });
	});
	await page.goto("http://probe.test/probe.html");
	await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true);
}, T);

afterAll(async () => {
	await browser?.close();
});

type Measured = { str: string; error?: string; glyphTop: number; glyphBottom: number; bandTop: number; bandBottom: number };

for (const scale of [1, 1.5]) {
	itA(`at the viewer's scale ${scale}, every line's band top and bottom are within 1 px of the printed glyphs`, async () => {
		const rows = await page.evaluate(async (s) => (window as unknown as { measure(s: number): Promise<Measured[]> }).measure(s), scale);
		console.log(`PDF-TEXT-LINE-BOX scale ${scale}: ${JSON.stringify(rows)}`);
		expect(errors).toEqual([]);
		expect(rows.length, "the fixture's twelve lines").toBe(12);
		expect(rows.filter((r) => r.error)).toEqual([]);
		for (const r of rows) {
			expect(Math.abs(r.bandTop - r.glyphTop), `${r.str} top`).toBeLessThanOrEqual(1);
			expect(Math.abs(r.bandBottom - r.glyphBottom), `${r.str} bottom`).toBeLessThanOrEqual(1);
		}
	}, T);
}
