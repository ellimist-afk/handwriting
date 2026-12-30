import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import type { BlockUnderInkApi, Look, Mount } from "./blockUnderInkPage";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { decodePng } from "./pngInk";

declare module "node:fs" {
	export function readFileSync(path: string): Uint8Array;
}
declare const process: { env: Record<string, string | undefined> };

const ASAR = process.env.HW_OBSIDIAN_ASAR ?? "", HAVE_ASAR = ASAR !== "" && existsSync(ASAR);
const OUT = process.env.HW_UB_OUT ?? "";
if (!HAVE_ASAR) console.log("EXPORT-UNDER-GROWN-BLOCK SKIP: HW_OBSIDIAN_ASAR is unset or missing; the cells that read a PDF are skipped");
const itA = (HAVE_ASAR ? it : it.skip) as typeof it;
const utf8 = (b: Uint8Array): string => new TextDecoder("utf-8").decode(b);

const APP_CSS = `*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: #fff; color: #222; --text-normal: #222; --text-faint: #ababab; --scrollbar-width: 12px; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:32px}
body.styled-scrollbars ::-webkit-scrollbar { width: 12px; height: 12px; background-color: transparent; }
@media print { .workspace-leaf-content { display: none !important; } }`;
const BESIDE = `@media screen { .workspace-leaf-content { display: block !important; } }`;
const FONT = `body { --font-text: Arial, sans-serif; }`;
const NO_BUTTONS = `.handwriting-block-lock, .handwriting-block-bin, .handwriting-mobile-tools, .handwriting-note-viewport-controls { opacity: 0 !important; transition: none !important; }`;

function asarFile(asar: Uint8Array, path: string): Uint8Array {
	const dv = new DataView(asar.buffer, asar.byteOffset, asar.byteLength), header = JSON.parse(utf8(asar.subarray(16, 16 + dv.getUint32(12, true)))) as { files: Record<string, unknown> };
	let node = header as unknown as { files?: Record<string, unknown>; offset?: string; size?: number };
	for (const part of path.split("/")) node = node.files![part] as typeof node;
	const from = 8 + dv.getUint32(4, true) + Number(node.offset);
	return asar.subarray(from, from + node.size!);
}

const READER_JS = `
import * as pdfjs from "/pdf.min.mjs";
pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
window.readPage = async (url, font) => {
	const doc = await pdfjs.getDocument({ url }).promise, page = await doc.getPage(1);
	const text = (await page.getTextContent()).items.filter(t => (t.str ?? "").trim()), size = Math.hypot(text[0].transform[2], text[0].transform[3]);
	const vp = page.getViewport({ scale: 2 * font / size }), canvas = document.createElement("canvas");
	canvas.width = Math.ceil(vp.width); canvas.height = Math.min(1700, Math.ceil(vp.height));
	const g = canvas.getContext("2d");
	g.fillStyle = "#ffffff"; g.fillRect(0, 0, canvas.width, canvas.height);
	await page.render({ canvasContext: g, viewport: vp }).promise;
	const out = { pages: doc.numPages, scale: size / 0.75 / font, png: canvas.toDataURL("image/png") };
	await doc.destroy();
	return out;
};
window.ready = true;`;

let script = "", browser: Browser, reader: Page | null = null, seq = 0;
const pdfs = new Map<string, Awaited<ReturnType<Page["pdf"]>>>();
beforeAll(async () => {
	if (OUT) mkdirSync(OUT, { recursive: true });
	const here = (name: string): string => fileURLToPath(new URL(name, import.meta.url));
	const out = await build({ entryPoints: [here("./blockUnderInkPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", alias: { obsidian: here("./blockUnderInkObsidian.ts") } });
	script = out.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--disable-lcd-text"] });
	if (!HAVE_ASAR) return;
	const asar = readFileSync(ASAR), served: Record<string, [string, string]> = {
		"/pdf.min.mjs": ["text/javascript", utf8(asarFile(asar, "lib/pdfjs/pdf.min.mjs"))],
		"/pdf.worker.min.mjs": ["text/javascript", utf8(asarFile(asar, "lib/pdfjs/pdf.worker.min.mjs"))],
		"/reader.html": ["text/html", `<!doctype html><html><body><script>window.activeWindow=window;window.activeDocument=document;</script><script type="module">${READER_JS}</script></body></html>`],
	};
	reader = await browser.newPage();
	await reader.route("http://reader.test/**", (route) => {
		const path = new URL(route.request().url()).pathname, pdf = pdfs.get(path), f = served[path];
		return pdf ? route.fulfill({ status: 200, contentType: "application/pdf", body: pdf }) : f ? route.fulfill({ status: 200, contentType: f[0], body: f[1] }) : route.fulfill({ status: 404 });
	});
	await reader.goto("http://reader.test/reader.html");
	await reader.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true);
}, 240_000);
afterAll(async () => {
	await browser?.close();
});

type Call = <K extends keyof BlockUnderInkApi>(fn: K, ...args: Parameters<BlockUnderInkApi[K]>) => Promise<Awaited<ReturnType<BlockUnderInkApi[K]>>>;
type Ink = "red" | "blue" | "orange";
interface Shot { w: number; h: number; kind: Uint8Array; rows: { top: number; foot: number }[]; left: number }
const TEXT = 1, KINDS: Record<Ink, number> = { red: 2, blue: 3, orange: 4 };

function shotOf(png: Uint8Array): Shot {
	const d = decodePng(png), kind = new Uint8Array(d.width * d.height), rows: Shot["rows"] = [];
	let left = Infinity;
	for (let y = 0; y < d.height; y++) {
		let text = 0;
		for (let x = 0; x < d.width; x++) {
			const i = (y * d.width + x) * d.channels, r = d.px[i]!, g = d.px[i + 1]!, b = d.px[i + 2]!, most = Math.max(r, g, b), least = Math.min(r, g, b);
			let k = 0;
			if (most - least < 24) k = most < 100 ? TEXT : 0;
			else if (most - least > 60) k = b === most ? KINDS.blue : r === most ? (g - b > 0.3 * (r - b) ? KINDS.orange : KINDS.red) : 0;
			kind[y * d.width + x] = k;
			if (k !== TEXT) continue;
			text++;
			left = Math.min(left, x);
		}
		if (text < 2) continue;
		const last = rows[rows.length - 1];
		if (last && y - last.foot <= 3) last.foot = y + 1;
		else rows.push({ top: y, foot: y + 1 });
	}
	return { w: d.width, h: d.height, kind, rows: rows.filter((r) => r.foot - r.top >= 8), left };
}

function inkIn(s: Shot, inks: Ink[], from: number, keep: Keep): { at: [number, number][]; x0: number; y0: number; x1: number; y1: number } {
	const kinds = inks.map((k) => KINDS[k]), out = { at: [] as [number, number][], x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
	for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) {
		if (!kinds.includes(s.kind[y * s.w + x]!) || !keep((x - s.left) / 2, (y - from) / 2)) continue;
		out.at.push([x, y]);
		out.x0 = Math.min(out.x0, x), out.x1 = Math.max(out.x1, x + 1), out.y0 = Math.min(out.y0, y), out.y1 = Math.max(out.y1, y + 1);
	}
	return out;
}

function without(a: ReturnType<typeof inkIn>, b: ReturnType<typeof inkIn>, near = 3): number {
	const w = b.x1 - b.x0 + 1, has = new Set(b.at.map(([x, y]) => (y - b.y0) * w + x - b.x0));
	let alone = 0;
	for (const [px, py] of a.at) {
		const x = px - a.x0, y = py - a.y0;
		let found = false;
		for (let dy = -near; dy <= near && !found; dy++) for (let dx = -near; dx <= near && !found; dx++) if (x + dx >= 0 && x + dx < w) found = has.has((y + dy) * w + x + dx);
		if (!found) alone++;
	}
	return alone / Math.max(1, a.at.length);
}

interface Between { over: number; under: number }
type Keep = (x: number, y: number) => boolean;
interface Part { inks: Ink[]; keep: Keep }
interface Parts { line: Part; block: Part }
const SPACE = 10;

function wrong(what: string, open: Shot, other: Shot, parts: Parts, at: Between, near: number): string[] {
	const out: string[] = [], said: Record<string, unknown> = { rows: [open.rows.length, other.rows.length] };
	const off = (name: string, a: number, b: number, space = 0): void => {
		said[name] = [a / 2, b / 2];
		if (b - a < -2 * near || b - a > 2 * (near + space)) out.push(`${name}: ${b / 2}, ${a / 2} in the open note`);
	};
	const from = open.rows[at.over]?.top ?? 0, to = other.rows[at.over]?.top ?? 0;
	const pair = (p: Part) => [inkIn(open, p.inks, from, p.keep), inkIn(other, p.inks, to, p.keep)] as const;
	const whole = (name: string, [a, b]: ReturnType<typeof pair>): boolean => {
		expect(a.at.length, `premise: ${name} is in the open note`).toBeGreaterThan(60);
		if (b.at.length === 0) {
			out.push(`${name}: nothing of it`);
			return false;
		}
		off(`${name}, from the text's left edge`, a.x0 - open.left, b.x0 - other.left);
		off(`${name}, its top under the text over it`, a.y0 - from, b.y0 - to, SPACE);
		const lost = without(a, b), more = without(b, a);
		said[`${name}, lost and more`] = [Math.round(lost * 1000) / 1000, Math.round(more * 1000) / 1000];
		if (lost > 0.02) out.push(`${name}: ${(lost * 100).toFixed(1)} percent of it is not there`);
		if (more > 0.02) out.push(`${name}: ${(more * 100).toFixed(1)} percent more than in the open note`);
		return true;
	};
	if (open.rows.length !== other.rows.length) out.push(`${other.rows.length} rows of text, ${open.rows.length} in the open note`);
	else {
		off("from the text over to the text under", open.rows[at.under]!.top - from, other.rows[at.under]!.top - to, SPACE);
		const line = pair(parts.line), block = pair(parts.block);
		if (whole("the line of ink", line)) {
			off("the line of ink, its foot over the text under it", open.rows[at.under]!.top - line[0].y1, other.rows[at.under]!.top - line[1].y1);
			expect(block[0].at.length, "premise: the block's ink is in the open note").toBeGreaterThan(60);
			if (block[1].at.length === 0) out.push("the block's ink: nothing of it");
			else if (block[0].y0 < line[0].y0) off("from the block's ink down to the line of ink", line[0].y0 - block[0].y1, line[1].y0 - block[1].y1);
			else off("from the line of ink down to the block's ink", block[0].y0 - line[0].y1, block[1].y0 - line[1].y1);
		}
	}
	console.log("UNDER A GROWN BLOCK", what, JSON.stringify(said));
	if (OUT) appendFileSync(`${OUT}/rows.jsonl`, `${JSON.stringify({ what, said, wrong: out })}\n`);
	return out;
}

const file = (what: string): string => `${OUT}/${String(++seq).padStart(3, "0")}-${what.replace(/[^A-Za-z0-9]+/g, "-").slice(0, 90)}`;
const kept = (name: string, bytes: Uint8Array): Uint8Array => {
	if (OUT) writeFileSync(name, bytes);
	return bytes;
};

async function note(o: Partial<Mount>, run: (call: Call, opened: Look, page: Page) => Promise<void>): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1200, height: 960 }, deviceScaleFactor: 2 });
	try {
		const page = await context.newPage();
		await page.setContent(`<!doctype html><body class="theme-light styled-scrollbars"></body>`);
		await page.addStyleTag({ content: APP_CSS + REAL_OBSIDIAN_CSS + css + FONT });
		await page.addScriptTag({ content: script });
		await page.evaluate(() => void ((SVGElement.prototype as unknown as HTMLElement).setCssStyles ??= HTMLElement.prototype.setCssStyles));
		const call: Call = (fn, ...args) => page.evaluate(([f, a]) => (window as unknown as { underInk: Record<string, (...x: unknown[]) => unknown> }).underInk[f as string]!(...(a as unknown[])), [fn, args] as const) as never;
		const opened = await call("mount", { files: { "Note.md": NOTE }, auto: true, height: 900, ...o });
		await run(call, opened, page);
		expect((await call("look")).errors, "page errors").toEqual([]);
	} finally {
		await context.close();
	}
}

async function openShot(call: Call, page: Page, what: string, width = 1084): Promise<Shot> {
	const style = await page.addStyleTag({ content: NO_BUTTONS });
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	const look = await call("look"), foot = look.lines[look.lines.length - 1]!.top + 40;
	expect(foot, "premise: the whole note is in its pane").toBeLessThan(look.pane.foot);
	const png = await page.screenshot({ clip: { x: look.corner.x - 28, y: look.corner.y, width: width + 28, height: foot } });
	await style.evaluate((el) => (el as HTMLElement).remove());
	return shotOf(kept(`${file(what)}-open.png`, png));
}

async function pdfShot(call: Call, page: Page, what: string): Promise<Shot> {
	const beside = await page.addStyleTag({ content: BESIDE });
	await call("read", "print", Number.NaN);
	const pdf = await page.pdf({ format: "Letter", margin: { top: "0.4in", right: "0.4in", bottom: "0.4in", left: "0.4in" }, printBackground: true });
	await page.evaluate(() => void window.dispatchEvent(new Event("afterprint")));
	await beside.evaluate((el) => (el as HTMLElement).remove());
	const path = `/pdf/${++seq}.pdf`, name = file(what);
	kept(`${name}.pdf`, pdf);
	pdfs.set(path, pdf);
	const got = await reader!.evaluate(([url, font]) => (window as unknown as { readPage(u: string, f: number): Promise<{ pages: number; scale: number; png: string }> }).readPage(url, font), [`http://reader.test${path}`, 10] as const);
	pdfs.delete(path);
	expect(got.pages, "premise: one page").toBe(1);
	console.log("PDF", what, "text at", Math.round(got.scale * 1000) / 1000);
	return shotOf(kept(`${name}-pdf.png`, Uint8Array.from(atob(got.png.slice(got.png.indexOf(",") + 1)), (c) => c.charCodeAt(0))));
}

async function readingShot(call: Call, page: Page, what: string, width = 1148): Promise<Shot> {
	await call("read", "reading", width);
	return shotOf(kept(`${file(what)}-reading.png`, await page.screenshot({ fullPage: true })));
}

const ROW = 15, ID = "6128f6fb-7e34-43f0-8a01-a8b1e74098b9";
const NOTE = ["---", `handwriting-page-id: ${ID}`, "---", "The first words of the note.", "", "A paragraph over the ink.", "", "", "", "", "", "The words under the ink.", "", "The last words of the note, a line of its own under them."].join("\n");
const AT: Between = { over: 1, under: 2 };
const top = (l: Look, n: number): number => l.lines.find((x) => x.n === n)!.top;
const word = (x: number, y0: number, y1: number, n = 12): number[][] => Array.from({ length: n }, (_, i) => [x + i * 6, i % 2 ? y1 : y0]);
const down = (x: number, y0: number, y1: number): number[][] => Array.from({ length: 13 }, (_, i) => [x + (i % 2) * 6, y0 + ((y1 - y0) * i) / 12]);

async function steps(call: Call, opened: Look): Promise<void> {
	const wrote = await call("write", [word(20, top(opened, 9) + 5, top(opened, 10) + 11), word(110, top(opened, 10) - 4, top(opened, 10) + 12), word(200, top(opened, 9) + 9, top(opened, 11) + 4)]);
	expect(wrote.strokes, "premise: written on the note").toHaveLength(3);
	expect(wrote.groups.map((g) => g.from >= NOTE.indexOf("The words under")), "premise: tied to the words under it").not.toContain(false);
	expect(wrote.groups.length, "premise: tied").toBeGreaterThan(0);
	const put = await call("insert", 6), tall = put.blocks[0]!.foot - put.blocks[0]!.top;
	expect(put.blocks, "premise: one block").toHaveLength(1);
	expect(put.blocks[0]!.foot, "premise: over the line of ink").toBeLessThan(put.ink!.top);
	await call("writeInBlock", 0, Array.from({ length: 30 }, (_, i) => [420 + i * 14, tall / 3 + (i % 2) * 18]));
	const grown = await call("writeInBlock", 0, down(560, tall / 2, tall + 40));
	expect(grown.blocks[0]!.foot - grown.blocks[0]!.top, "premise: the block grew").toBeGreaterThan(tall + ROW);
	expect(top(grown, 12) - top(opened, 12), "premise: the text under it went down").toBeGreaterThan(tall);
}

const PARTS: Parts = { line: { inks: ["red"], keep: () => true }, block: { inks: ["blue"], keep: () => true } };
const NEAR_PDF = 2.5, NEAR = 1.5;

async function compare(call: Call, page: Page, what: string, parts = PARTS, at = AT, width = 1084): Promise<void> {
	const open = await openShot(call, page, what, width);
	const pdf = HAVE_ASAR ? wrong(`${what}, PDF`, open, await pdfShot(call, page, what), parts, at, NEAR_PDF) : [];
	const reading = wrong(`${what}, Reading view`, open, await readingShot(call, page, what, width + 64), parts, at, NEAR);
	expect((await call("look")).errors, "page errors").toEqual([]);
	expect({ pdf, reading }, what).toEqual({ pdf: [], reading: [] });
}

it("a line of ink under a paragraph, a handwriting block put in between them and grown: the PDF and Reading view show it as the open note does", async () => {
	await note({}, async (call, opened, page) => {
		await steps(call, opened);
		await compare(call, page, "ink, then a block over it");
	});
}, 120_000);
