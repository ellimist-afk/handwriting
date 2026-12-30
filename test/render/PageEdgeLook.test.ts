import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { decodePng } from "./pngInk";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

let browser: Browser, bundle: string;

beforeAll(async () => {
	const b = await build({
		entryPoints: [fileURLToPath(new URL("./regularNoteZoomPage.ts", import.meta.url))],
		bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) },
	});
	bundle = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);

afterAll(async () => { await browser?.close(); });

const PANE = { w: 945, h: 834 } as const;
type Look = { name: string; body: string; page: string; text: string; darker: number; line: string | null };
const LIGHT: Look = { name: "light", body: "theme-light", page: "#ffffff", text: "#222222", darker: 20, line: null };
const LOOKS: Look[] = [
	LIGHT,
	{ name: "light grey", body: "theme-light", page: "#e6e6ea", text: "#222222", darker: 15, line: null },
	{ name: "dark",body: "theme-dark", page: "#1e1e1e", text: "#dadada", darker: 7, line: null },
	{ name: "the darkest page without a line", body: "theme-dark", page: "#161616", text: "#dadada", darker: 5, line: null },
	{ name: "nearly black", body: "theme-dark", page: "#0a0a0a", text: "#dadada", darker: 0, line: "93,93,93" },
	{ name: "black", body: "theme-dark", page: "#000000", text: "#dadada", darker: 0, line: "87,87,87" },
	{ name: "Boox mode, light", body: "theme-light handwriting-boox", page: "#ffffff", text: "#222222", darker: 20, line: "154,154,154" },
	{ name: "Boox mode, dark", body: "theme-dark handwriting-boox", page: "#1e1e1e", text: "#dadada", darker: 7, line: "105,105,105" },
];

const rz = (page: Page, method: string, ...args: unknown[]) => page.evaluate(([m, a]) => (window as any).regularZoom[m](...a), [method, args] as const);

async function mounted(look: Look): Promise<Page> {
	const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2 });
	await page.addStyleTag({ content: `${css}${REAL_OBSIDIAN_CSS}
		body { --background-primary: ${look.page}; --text-normal: ${look.text}; }
		.view-content { background: var(--background-primary); color: var(--text-normal); }
		.hw-tear-text { visibility: hidden; }` });
	await page.evaluate(names => document.body.classList.add("handwriting-page-guides-off", ...names), look.body.split(" "));
	await page.addScriptTag({ content: bundle });
	await page.evaluate(() => (window as any).canvasMode.install());
	await page.evaluate(([pane]) => (window as any).scrollColumnAnchor.runTearMount(1, 0, pane, true, { fx: 0.5, fy: 0.5 }), [{ w: PANE.w, h: PANE.h }] as const);
	await canvas(page, false);
	await rz(page, "setEnabled", true);
	await page.evaluate(() => (window as any).canvasMode.settle(2));
	await rz(page, "ownRoom");
	return page;
}

async function canvas(page: Page, on: boolean) {
	await page.evaluate(g => (window as any).scrollColumnAnchor.setScrollExpansionEnabled(g), on);
	await rz(page, "setBarCanvas", on);
}

type Rgb = [number, number, number];
async function pixels(p: Page, clip: { x: number; y: number; width: number; height: number }): Promise<Rgb[][]> {
	const { width, height, channels, px } = decodePng(await p.screenshot({ clip }));
	return Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => Array.from(px.slice((y * width + x) * channels, (y * width + x) * channels + 3)) as Rgb));
}

type Side = "left" | "top" | "right" | "foot";
async function over(p: Page, side: Side): Promise<Rgb[]> {
	const { box } = await rz(p, "pageBox") as { box: { x: number; y: number; width: number; height: number } };
	const from = Math.floor({ left: box.x, right: box.x + box.width, top: box.y, foot: box.y + box.height }[side]) - 6;
	const run = side === "left" || side === "right"
		? (await pixels(p, { x: from, y: 235, width: 12, height: 1 }))[0]!
		: (await pixels(p, { x: Math.round(side === "top" ? box.x + 40 : box.x + box.width - 40), y: from, width: 1, height: 12 })).map(row => row[0]!);
	return side === "left" || side === "top" ? run.reverse() : run;
}

function lineIn(run: Rgb[]): string[] {
	const page = run[0]!, out = run.at(-1)!;
	return run.filter(px => px.every((v, c) => v > Math.max(page[c]!, out[c]!) + 3) || px.every((v, c) => v < Math.min(page[c]!, out[c]!) - 3)).map(px => px.join(","));
}

const rgbOf = (hex: string) => [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16)).join(",");

async function edgesLookRight(p: Page, look: Look, zoom: string, sides: Side[]) {
	for (const side of sides) {
		const run = await over(p, side), page = run[0]!, out = run.at(-1)!;
		const seen = `${side} edge at ${zoom}: ${run.map(px => px.join(",")).join(" ")}`;
		expect(page.join(","), `premise: the run starts on the page, ${seen}`).toBe(rgbOf(look.page));
		const line = lineIn(run);
		if (look.line) {
			expect.soft(line, `the line, ${seen}`).toContain(look.line);
			expect.soft(line.length, `the line's width, ${seen}`).toBeLessThanOrEqual(3);
		} else expect.soft(line, `no line, ${seen}`).toEqual([]);
		expect.soft(Math.min(...page.map((v, c) => v - out[c]!)), `how much darker the outside is than the page, ${seen}`).toBeGreaterThanOrEqual(look.darker);
	}
}

async function besideText(p: Page, look: Look): Promise<number> {
	const { x, y } = await rz(p, "pageBox") as { x: number; y: number };
	const text = await p.evaluate(() => document.querySelector(".cm-line")!.getBoundingClientRect().left);
	const left = await pixels(p, { x: x + 1, y: y + 130, width: Math.floor(text - x) - 9, height: 400 });
	const right = await pixels(p, { x: x + 700, y: y + 130, width: 215, height: 400 });
	return [...left, ...right].flat().filter(px => px.join(",") !== rgbOf(look.page)).length;
}

for (const look of LOOKS) {
	it(`${look.name}: ${look.line ? "a line" : "the shade alone, no line,"} shows the zoomed page's edge; at 100 percent and with Infinite canvas on nothing does`, async () => {
		const p = await mounted(look);
		try {
			expect(await besideText(p, look), "at 100 percent, never zoomed").toBe(0);

			await rz(p, "scaleTo", .6);
			if (look !== LIGHT) await edgesLookRight(p, look, "60 percent", ["left", "right"]);
			expect(await besideText(p, look), "premise: the reading beside the text sees the edge at 60 percent").toBeGreaterThan(0);

			await rz(p, "scaleTo", 1.5);
			await rz(p, "gapFlush");
			await rz(p, "gapPull", false);
			await edgesLookRight(p, look, "150 percent", ["left", "top"]);
			await rz(p, "gapPull", true);
			await edgesLookRight(p, look, "150 percent", ["right", "foot"]);

			await rz(p, "scaleTo", 1);
			await p.evaluate(() => (window as any).canvasMode.settle(72));
			expect(await besideText(p, look), "back at 100 percent").toBe(0);

			await canvas(p, true);
			await rz(p, "scaleTo", .6);
			expect(await besideText(p, look), "at 60 percent with Infinite canvas on").toBe(0);
		} finally { await p.close(); }
	}, 120_000);
}
