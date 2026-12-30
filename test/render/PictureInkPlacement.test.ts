import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

declare const process: { env: Record<string, string | undefined> };
const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
let browser: Browser, bundle: string;

beforeAll(async () => {
	const b = await build({
		stdin: { contents: surface, resolveDir: here("."), loader: "ts" },
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
		alias: { obsidian: here("../obsidian-stub.ts") },
	});
	bundle = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
});
afterAll(async () => { await browser?.close(); });

async function paint(name: string, y: number, dy: number) {
	const page = await browser.newPage({ viewport: { width: 500, height: 240 } });
	try {
		const errors: string[] = [];
		page.on("pageerror", e => errors.push(e.message));
		await page.setContent("<!doctype html><html><body class='theme-light'></body></html>");
		await page.addStyleTag({ content: readFileSync(here("../../styles.css"), "utf8") });
		await page.addStyleTag({ content: "body{margin:0;background:white}.markdown-preview-view{position:relative;font:16px/24px sans-serif;width:500px;height:220px}" });
		await page.addScriptTag({ content: bundle });
		const info = await page.evaluate(([y, dy]) => (window as any).draw(y, dy), [y, dy]);
		expect(info.lines).toEqual(["first", "second"]);
		expect(info.hadRoom).toBe(true);
		expect(info.released).toBe(true);
		expect(info.same).toBe(true);
		const reading = await page.screenshot();
		await page.evaluate(() => (window as any).swap());
		const path = page.locator("svg.handwriting-embed-ink path").first();
		await path.waitFor({ state: "attached" });
		const bounds = await path.boundingBox();
		const print = await page.screenshot();
		expect(errors).toEqual([]);
		for (const [view, pixels] of [["reading", reading], ["print", print]] as const) {
			console.log(name, view, createHash("sha256").update(pixels).digest("hex"));
			if (process.env.HW_INK_PICTURES) writeFileSync(process.env.HW_INK_PICTURES + name + "-" + view + ".png", pixels);
		}
		return { reading, print, bounds, point: info.point };
	} finally { await page.close(); }
}

it("P3e P3i plain ink keeps its pixels and releases blank room in Reading view and print", async () => {
	const plain = await paint("plain", 40, 0);
	expect(plain.bounds?.width).toBeGreaterThan(50);
	expect(plain.point).toBe(40);
	const again = await paint("reopened", 40, 0);
	expect(again.reading.equals(plain.reading)).toBe(true);
	expect(again.print.equals(plain.print)).toBe(true);
});

it("P3a a line keeps the picture's vertical move through the print swap", async () => {
	const target = await paint("reference", 60.125, 0);
	const moved = await paint("handed", 40, 20.125);
	expect.soft(moved.point).toBe(60.125);
	expect.soft(moved.bounds).toEqual(target.bounds);
	expect.soft(moved.reading.equals(target.reading)).toBe(true);
	expect(moved.print.equals(target.print)).toBe(true);
});

const surface = `
import { attachEmbedInkOnceReady, initEmbedInkAttachments, initEmbedInkRefresh,
	initEmbedInkColumnWidth, placeStrokes } from "../../src/inline/EmbedInk";
import { lineSources, measureSpans, holdBlankRoom, holdsBlankRoom } from "../../src/inline/EmbedInkMeasure";
import { emptyPage, parsePage, serializePage } from "../../src/model/PageData";
import { installObsidianDom } from "./obsidianDom";
installObsidianDom();
const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve()));
window.draw = async (y, dy) => {
	const parent = document.body.createDiv();
	const root = parent.createDiv({ cls: "markdown-preview-view markdown-rendered" });
	const sources = new Map();
	for (const [n, text] of ["first", "second"].entries()) {
		const el = root.createDiv();
		el.createEl("p", { text });
		sources.set(el, { section: () => ({ lineStart: n, lineEnd: n, text: "first\\nsecond" }), cached: () => null });
	}
	lineSources.set(root, sources);
	const spans = measureSpans(root);
	holdBlankRoom(root, spans, [{ above: 0, below: 1, from: 1, to: 2 }], true);
	const hadRoom = holdsBlankRoom(root);
	const ink = { id:"s", createdAt:1, tool:"pen", color:"#112233", width:3,
		points:[{ x:110, y, pressure:0.5, t:0 }, { x:160, y:y+8, pressure:0.5, t:1 }, { x:200, y, pressure:0.6, t:2 }] };
	const attachments = dy ? [{ v:1, id:"att-picture-line-kept", strokeIds:["s"], shown:{ dx:0, dy },
		target:{ kind:"range", from:0, to:5, text:"first", before:"", after:" second" }, ref:{ x:0, y:-dy },
		layout:{ width:500, font:16 }, probe:{ id:"s", x:110, y } }] : [];
	const page = parsePage(serializePage({ ...emptyPage("page"), strokes:[ink], attachments }), "page").data;
	const { strokes } = page;
	const plain = placeStrokes(root, strokes);
	const released = !holdsBlankRoom(root);
	initEmbedInkRefresh(() => strokes);
	initEmbedInkAttachments(() => page.attachments ?? []);
	initEmbedInkColumnWidth(() => 500);
	const point = placeStrokes(root, strokes, undefined, 1, "ink.md").strokes[0].points[0].y;
	attachEmbedInkOnceReady(root, root, "ink.md", () => strokes);
	await frame(); await frame();
	window.swap = async () => {
		parent.className = "print";
		window.dispatchEvent(new Event("beforeprint"));
		await frame(); await frame();
	};
	return { lines:spans.lines, hadRoom, released, same:plain.strokes === strokes && !plain.key, point };
};
`;
