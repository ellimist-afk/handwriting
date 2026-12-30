import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import type { BlockColumnApi } from "./blockColumnWidthPage";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Act, PenInBlockApi, Through, Tool } from "./penInBlockScrollPage";

const APP_CSS = `*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: #fff; --file-margins: 32px 32px; --scrollbar-width: 12px; --scrollbar-height: 12px; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}
body.styled-scrollbars ::-webkit-scrollbar { width: var(--scrollbar-width); height: var(--scrollbar-height); background-color: transparent; }`;
const TEXT = Array.from({ length: 120 }, (_, i) => `line ${i + 1} of a note to write on`).join("\n");
const FAR = 240, up = (zoom: number): number => Math.round(-320 / zoom);
const BLOCK = 70, ROW = 24;

let script = "", browser: Browser;
beforeAll(async () => {
	const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
	const out = await build({ entryPoints: [here("./penInBlockScrollPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", alias: { obsidian: here("./blockColumnWidthObsidian.ts") } });
	script = out.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);
afterAll(async () => { await browser?.close(); });

async function contact(zoom: number, acts: Act[], tool: Tool = "pen", full = tool !== "pen"): Promise<Through> {
	const context = await browser.newContext({ viewport: { width: 1300, height: 860 }, deviceScaleFactor: 1 });
	try {
		const page = await context.newPage();
		await page.setContent('<!doctype html><body class="theme-light styled-scrollbars"></body>');
		await page.addStyleTag({ content: APP_CSS + REAL_OBSIDIAN_CSS + css });
		await page.addScriptTag({ content: script });
		const column = <K extends keyof BlockColumnApi>(fn: K, ...args: unknown[]) => page.evaluate(([f, a]) => (window as any).blockColumn[f](...a), [fn, args] as const) as Promise<Awaited<ReturnType<BlockColumnApi[K]>>>;
		const pen = <K extends keyof PenInBlockApi>(fn: K, ...args: Parameters<PenInBlockApi[K]>) => page.evaluate(([f, a]) => (window as any).penInBlock[f](...a), [fn, args] as const) as Promise<Awaited<ReturnType<PenInBlockApi[K]>>>;
		await column("mount", { text: TEXT, readable: true, paneW: 1201 });
		await column("insert", BLOCK);
		const at = full ? (acts.some((a) => a.by! < 0) ? 20 : 250) : 500;
		if (acts.some((a) => a.higher)) await pen("pictureOver", BLOCK - Math.ceil((at + 100) / (ROW * zoom)));
		await pen("bring", 500, BLOCK);
		if (full) await pen("fill");
		if (zoom !== 1) expect((await column("zoom", zoom)).k, "premise: the zoom").toBeCloseTo(zoom, 6);
		await pen("bring", at + 40 * zoom);
		const s = await pen("through", acts, tool);
		expect(s.onNote, "premise: the contact landed in the block, the note itself got nothing").toBe(0);
		expect(Math.abs(s.behind - 40), `premise: the ink layer stood 40 px of scroll behind at the landing, ${s.behind}`).toBeLessThanOrEqual(1);
		expect(Math.abs(s.scrolled - acts.reduce((n, a) => n + (a.by ?? 0) + (a.higher ?? 0), 0)), `premise: the page scrolled under the pen, ${s.scrolled} px`).toBeLessThanOrEqual(1);
		expect((await column("look")).errors, "page errors").toEqual([]);
		return s;
	} finally {
		await context.close();
	}
}
const told = (line: readonly [number, number][]): string => JSON.stringify(line.map((p) => p.map((v) => Math.round(v * 10) / 10)));
function goesWithThePen(s: Through, hand: number): void {
	expect(s.strokes.length, "premise: one stroke in the block").toBe(1);
	const line = s.strokes[0]!, step = line.at(-1)![1] - line[0]![1];
	expect(Math.abs(step - hand * s.unit), `TORN in the block, px of the step that are not the scroll by hand, ${hand} px: ${told(line)}`).toBeLessThan(1);
	expect(s.off, `px of the block from where the pen was: ${told(line)}, the pen ${told(s.road)}`).toBeLessThan(hand ? 6.5 : 1.5);
	expect(s.hover, "px of the screen from the pen a hover is taken after the lift").toBeLessThan(0.5);
}

for (const zoom of [1, 1.5]) describe(`at ${zoom * 100} percent`, () => {
	it.each([100, FAR, -100, -FAR])("the page scrolls %d px by hand: the stroke goes on under the pen", async (by) => {
		const s = await contact(zoom, [{ by }], "pen", true);
		if (by === FAR) expect(Math.abs(s.went - FAR - 40), `premise: the ink layer went after it with the pen down, ${s.went} px`).toBeLessThanOrEqual(1);
		goesWithThePen(s, by);
	}, 120_000);

	it.each([80, FAR, -80, up(zoom)])("a picture above gets %d px higher: the saved stroke is one level line, though the ink layer goes after the page", async (higher) => {
		const s = await contact(zoom, [{ higher }]);
		if (Math.abs(higher) >= FAR) expect(Math.abs(s.went), `premise: the ink layer went after the page with the pen down, ${s.went} px`).toBeGreaterThan(100);
		goesWithThePen(s, 0);
	}, 120_000);

	it("a picture above gets 240 px higher and then the page scrolls 100 px by hand: only the scroll by hand counts", async () => {
		goesWithThePen(await contact(zoom, [{ higher: FAR }, { by: 100 }], "pen", true), 100);
	}, 120_000);

	it.each([["below", FAR], ["above", -FAR]] as const)("the pen stands %s the block after the scroll: the stroke is as if the pen had left the block by itself", async (_, by) => {
		const scrolled = await contact(zoom, [{ by }]), itself = await contact(zoom, [{ pen: by * zoom }]);
		const y = itself.road.at(-1)![1];
		expect(by > 0 ? y - itself.high : -y, "premise: the pen left the block as it was, px past its edge").toBeGreaterThan(20);
		expect(scrolled.box, "the block's box").toEqual(itself.box);
		expect(scrolled.strokes.map((l) => l.length), "points of the line").toEqual(itself.strokes.map((l) => l.length));
		const apart = scrolled.strokes.flatMap((l, i) => l.map((p, j) => Math.hypot(p[0] - itself.strokes[i]![j]![0], p[1] - itself.strokes[i]![j]![1])));
		expect(Math.max(...apart), `px between the two lines: ${told(scrolled.strokes.flat())} and ${told(itself.strokes.flat())}`).toBeLessThan(0.5);
	}, 120_000);

	const HAND = 100, WAYS: [string, Act[]][] = [["nothing moves", []], ["the page scrolls 60 px by hand", [{ by: 60 }]], [`the page scrolls ${HAND} px by hand`, [{ by: HAND }]], [`the page scrolls ${FAR} px by hand`, [{ by: FAR }]], ["a picture above gets 80 px higher", [{ higher: 80 }]]];
	const UNDER = [...WAYS.map((w) => [...w, "loop"] as const), ...WAYS.map((w) => [...w, "drag"] as const), [...WAYS[2]!, "eraser"] as const, [...WAYS[3]!, "eraser"] as const];
	it.each(UNDER)("%s, %j, under the %s: it works where the pen is, and nowhere else, and is drawn there", async (_, acts, tool) => {
		const s = await contact(zoom, acts, tool);
		if (acts[0]?.by === FAR) expect(Math.abs(s.went), `premise: the ink layer went after the page with the pen down, ${s.went} px`).toBeGreaterThan(100);
		if (tool === "drag") expect(s.off, "px of the block from the pen, the ink the lasso moved").toBeLessThan(1.5);
		else {
			expect(s.under, "premise: marks under it").toBeGreaterThan(1);
			expect({ missed: s.missed, others: s.others }, "marks under it that were left, and others that were taken").toEqual({ missed: 0, others: 0 });
		}
		expect(s.drawn, "px of the screen the drawn loop or box is off before the lift").toBeLessThan(3);
		expect(s.hover, "px of the screen from the pen a hover is taken after the lift").toBeLessThan(0.5);
	}, 120_000);
});

it("at 150 percent the ink layer goes after the page at the size it has: the page gets no longer by it, and the lift gives the layer the size it wants", async () => {
	const s = await contact(1.5, [{ by: FAR }], "pen", true), { landing, down, lift } = s.layer;
	expect(landing.asks, "premise: the ink layer wants another size than it has").not.toEqual(landing.size);
	expect(Math.abs(s.went - FAR - 40), `the ink layer went after the page with the pen down, ${s.went} px`).toBeLessThanOrEqual(1);
	expect(down.size, "its size with the pen down").toEqual(landing.size);
	expect(down.range, "how far the page can scroll").toEqual(landing.range);
	expect(lift.size, "its size after the lift").toEqual(lift.asks);
}, 120_000);
