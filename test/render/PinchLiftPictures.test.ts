import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Truth } from "./oldInkZoomedPage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const EXTRA_CSS = `body { --size-4-8: 32px; --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0}`;
let script = "", browser: Browser;
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./pinchLiftPicturesPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--force-device-scale-factor=1", "--window-size=1200,1000", "--disable-lcd-text"] });
}, 180_000);
afterAll(() => browser?.close());

type Picture = { k: number; white: number; strokes: number; want: number; off: number; beside: number; words: number; layers: string; live: boolean; ms: number };
const NOTE = Array.from({ length: 400 }, (_, i) => `Line ${i + 1} of the note, a few plain words.`).join("\n"), LINES = Array.from({ length: 24 }, (_, i) => 4 + 9 * i), ACROSS = 239;

async function inWindow(then: (ask: <T>(what: string, ...a: unknown[]) => Promise<T>) => Promise<void>): Promise<void> {
	const context = await browser.newContext({ viewport: null, hasTouch: true });
	try {
		const page = await context.newPage(), errors: string[] = [];
		page.on("pageerror", e => { errors[errors.length] = e.message.slice(0, 200); });
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS });
		await page.addScriptTag({ content: script });
		await then(<T>(what: string, ...a: unknown[]): Promise<T> => page.evaluate(([what, a]) => (window as any).oi[what](...a), [what, a] as const) as Promise<T>);
		expect(errors, "page errors").toEqual([]);
	} finally { await context.close(); }
}

for (const canvas of [false, true]) for (const to of [0.971, 0.997, 1.012, 1.029]) it(`${canvas ? "Infinite canvas" : "a regular note"}, let go at ${to}: in every picture the pane is full of rows, and each old stroke is there once, on its row`, async () => {
	let tops: number[] = [];
	await inWindow(async ask => { await ask("open", NOTE, ""); tops = (await ask<Truth>("truth")).tops; });
	await inWindow(async ask => {
		await ask("open", NOTE, await ask("old", LINES.map(n => ({ id: `${n}`, y: tops[n - 1]! + 8 }))));
		await ask("canvas", canvas);
		const own = await ask<Picture>("pictureNow", LINES, ACROSS);
		expect(own.strokes, "premise: old strokes in the note as opened").toBeGreaterThan(3);
		await ask("lifts", 0.25, 400, 400, 1500);
		const seen = await ask<Picture[]>("pictures", LINES, ACROSS, to, canvas ? 20 : 400, 400);
		console.log(`SAID ${canvas ? "canvas" : "regular"}, let go at ${to}, the strokes as opened ${own.strokes} of ${own.want}, ${own.beside} px across: ms after the lift, zoom, white, strokes of, px down off, px across off, words' left, layers left:wide:inked px\n${seen.map((p, i) => `SAID   ${i} ${p.live ? "down" : `${p.ms} ms`} | ${p.k} | ${p.white} | ${p.strokes} of ${p.want} | ${p.off} | ${p.beside} | ${p.words} | ${p.layers}`).join("\n")}`);
		expect(seen.filter(p => !p.live).length, "premise: pictures after the lift, the last of them at rest").toBeGreaterThan(7);
		expect(seen.filter(p => p.live).length, "premise: pictures with the fingers down").toBeGreaterThan(0);
		expect(Math.min(...seen.map(p => p.want)), "premise: old strokes in the pane").toBeGreaterThan(3);
		expect.soft(seen.at(-1)!.k, "the last picture's zoom, percent").toBe(100);
		for (const [i, p] of seen.entries()) {
			const what = `picture ${i}${i === seen.length - 1 ? ", at rest" : ""}`;
			expect.soft(p.white, `${what}: px of the pane's height without a row`).toBeLessThanOrEqual(1);
			expect.soft(p.strokes, `${what}: old strokes seen`).toBe(p.want);
			expect.soft(Math.max(p.off, Math.abs(p.beside - own.beside * p.k / 100)), `${what}: px of the glass from a stroke to its place on its row`).toBeLessThanOrEqual(p.live ? 5 : 2);
		}
	});
}, 60_000);
