import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Gone, Height } from "./headingsDressedPage";
import type { About, Seen, Stroke } from "./penInZoomPage";

declare const process: { env: Record<string, string | undefined> };
const OUT = process.env.HW_WHEEL_OUT ?? "";
const DENSE = Array.from({ length: 600 }, (_, i) => (i % 4 === 3 ? `row ${i + 1} of plain text` : `# Heading ${i + 1} of the note`)).join("\n");
const middle = (n: number, high: number) => { const tall = (m: number) => (m % 4 === 0 ? 24 : high); let top = 0; for (let m = 1; m < n; m++) top += tall(m); return top + tall(n) / 2; };
const EXTRA_CSS = `.cm-content{letter-spacing:calc(8.796875px - 1ch)} body { --size-4-8: 32px; --file-margins: 32px 32px; --file-folding-offset: 24px; margin: 0; background: #fff; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}`;
const ABOUT = 61, OLD = 100;
const WITHIN = 6000;
const STILL = 3500;

let browser: Browser, script = "";
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./penInZoomPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);
afterAll(() => browser?.close());

type Way = { canvas: boolean; eraser?: boolean; at?: number; lost?: boolean };
async function written(way: Way) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: true });
	try {
		const page = await context.newPage(), call = <T>(of: string, what: string, ...a: unknown[]): Promise<T> => page.evaluate(([of, what, a]) => (window as any)[of][what](...a), [of, what, a] as const) as Promise<T>;
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS });
		await page.addScriptTag({ content: script });
		await call("zc", "mount", { text: DENSE, theme: "stock", readable: false, gutter: false, blocks: true, history: true, paneX: 60, paneW: 1300, paneH: 840 });
		await call("hd", "dress");
		if (way.canvas) await call("zc", "canvas", true);
		const high = (await call<{ heads: Height[] }>("hd", "record")).heads[0]!.height;
		await call("hd", "readTo", 1800);
		await page.waitForTimeout(700);
		const aim = await call<{ x: number; y: number }>("zl", "aimOn", "a heading far from any block", ABOUT - 1 - Math.floor((ABOUT - 1) / 4), "middle");
		await call("hd", "old", "old", "pen", 40, middle(OLD, high));
		await page.waitForTimeout(500);
		const before = (await call<About>("pz", "about", "old")).line;
		if (way.lost ?? true) await call("hd", "lose");
		await call("pz", "watch");
		await page.evaluate(async ({ x, y, down, held }) => {
			const frame = () => new Promise<void>(r => requestAnimationFrame(() => r())), pane = document.querySelector(".cm-scroller")!;
			for (let i = 0; i < 7; i++) { pane.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaY: Math.log(4) / 7 / 0.002, deltaMode: 0, clientX: x, clientY: y })); await frame(); }
			await (window as any).pz.pen(x - 60, y + down, 24, "pointerup", held);
		}, { ...aim, down: way.at ?? 2, held: way.eraser ? 32 : 1 });
		await page.waitForTimeout(1200);
		await call("pz", "painted", 20, 20_000);
		await call("pz", "inkPassed", 20_000);
		const out = { before, ...await call<Seen>("pz", "seen"), made: await call<Stroke[]>("pz", "made"), old: await call<About>("pz", "about", "old") };
		await call("hd", "press", 1);
		await call("hd", "still", STILL);
		const r = { ...out, back: await call<About>("pz", "about", "old"), gone: await call<Gone>("hd", "goneTo", "old", OLD, WITHIN), painted: await call<{ px: number; seen: number | null } | null>("pz", "strayed", "old", OLD) };
		if (OUT) appendFileSync(OUT, JSON.stringify({ way, ...r }) + "\n");
		return r;
	} finally { await context.close(); }
}

describe("the pen comes down within 150 ms of the wheel's last step", () => {
	it.each<[string, Way]>([
		["the pen, Infinite canvas on", { canvas: true }],
		["the pen, Infinite canvas off", { canvas: false }],
		["the pen far above the wheel's line", { canvas: true, at: -250 }],
		["the eraser", { canvas: true, eraser: true }],
	])("%s: the headings have their look in every painted frame from there on, what it wrote stands by its words, and old ink waits for its line until its row is drawn at 100 percent", async (_, way) => {
		const r = await written(way), told = await written({ ...way, lost: false }), say = JSON.stringify({ lost: r, told });
		expect([r.k < 0.3, r.contacts[0]!.taken, r.contacts[0]!.line !== null, r.under.frames > 5, r.before], `premise: zoomed out, the plugin took the pen on a line of text, it was painted, and old ink had no line: ${say}`).toEqual([true, true, true, true, null]);
		expect([r.ends.map(e => [e.untold, e.pen]), told.ends.some(e => e.untold)], `premise: the settle ended as the pen came down, its lines told to nobody; and in the control they were told of: ${say}`).toEqual([[[true, true]], false]);
		expect([r.under.bare, r.after.bare], `headings in the pane as plain text in a painted frame, under the pen and after it: ${say}`).toEqual([0, 0]);
		expect([r.under.white, r.after.white], `px of the pane that are white in one: ${say}`).toEqual([0, 0]);
		expect(r.under.moved, `how far the line under the pen moved while it was down, px, beside the same with nothing lost: ${say}`).toBeLessThanOrEqual(Math.max(1, told.under.moved + 0.3));
		expect(r.after.moved, `and after it: ${say}`).toBeLessThanOrEqual(Math.max(1, told.after.moved + 0.3));
		expect(Math.abs(r.nib ?? 1e6), `and from the last painted frame before the pen to the first one after: ${say}`).toBeLessThanOrEqual(Math.max(1, Math.abs(told.nib ?? 0) + 0.3));
		expect(r.made.length, `strokes: ${say}`).toBe(way.eraser ? 0 : 1);
		for (const s of r.made) expect([s.rides, Math.abs(s.off ?? 1e6) <= 3, s.long > 0.8, (s.first ?? [1e6, 1e6]).map(px => Math.abs(px) <= 1)], `the line it was written on, its place there, its length, and its first point where the pen came down: ${say}`).toEqual([s.on, true, true, [true, true]]);
		const waits = ({ line, moved, drawn }: About) => [line, moved, drawn[1] >= OLD];
		expect([r, told].map(w => waits(w.old)), `old ink out there, and with nothing lost: no line, not moved, though its row is drawn: ${say}`).toEqual([[null, 0, true], [null, 0, true]]);
		expect([r, told].map(w => waits(w.back)), `and ${STILL} ms after the page is back at 100 percent, where nobody has drawn its row yet: ${say}`).toEqual([[null, 0, false], [null, 0, false]]);
		expect([r, told].map(w => w.gone.line), `its line within ${WITHIN} ms once somebody has gone down to its row: ${say}`).toEqual([OLD, OLD]);
		expect([r, told].map(w => [w.gone.off, w.painted?.seen].map(px => Math.abs(px ?? 1e6) <= 1)), `within 1 px of that row's middle, and painted there: ${say}`).toEqual([[true, true], [true, true]]);
	}, 120_000);
});
