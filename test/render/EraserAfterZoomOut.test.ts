import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

/* eslint-disable @typescript-eslint/no-explicit-any */
const here = (f: string): string => fileURLToPath(new URL(f, import.meta.url));
const PAGE_ID = "75d1627a-c4d7-4a11-947d-bc26b7f83c20";
const INK = ((): string => {
	const d = JSON.parse(readFileSync(here("./fixtures/alan-ink-75d1627a.json"), "utf8")) as { strokes: Array<{ pts: number[] }> };
	const inside = (p: number[]): boolean => { for (let i = 0; i + 1 < p.length; i += 4) if (p[i]! < 0 || p[i]! > 3600 || p[i + 1]! < 0 || p[i + 1]! > 2400) return false; return true; };
	return JSON.stringify({ ...d, strokes: d.strokes.filter(s => inside(s.pts)) });
})();
const TEXT = Array.from({ length: 60 }, (_, i) => `L${String(i + 1).padStart(2, "0")} ${"amber river stone candle meadow ".repeat(3).trim()}`).join("\n");

let browser: Browser, script = "";
beforeAll(async () => {
	const b = await build({ entryPoints: [here("./eraserAfterZoomOutPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, args: ["--window-size=1700,1000"] });
}, 180_000);
afterAll(async () => { await browser?.close(); });

async function rub(name: string, opts: { whole?: boolean; attach?: boolean; how?: "fingers" | "bar" | "third"; late?: boolean; out?: boolean; scale?: number } = {}): Promise<any> {
	const page = await browser.newPage({ viewport: { width: 1700, height: 1000 }, deviceScaleFactor: opts.scale ?? 1 }), errors: string[] = [];
	page.on("pageerror", e => { if (!e.message.includes("ResizeObserver loop")) errors.push(e.message.slice(0, 200)); });
	try {
		await page.setContent(`<!doctype html><body class="theme-dark" style="margin:0; --font-text-size:19px; --background-modifier-border:#777777"></body>`);
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addScriptTag({ content: script });
		const m = await page.evaluate(a => (window as any).rubber.mount(...a), [INK, PAGE_ID, 1185, 710, TEXT, opts.whole ?? true, opts.attach ?? false]) as any;
		expect([m.strokes, m.zoom, m.target !== null, m.attached], "premise: every stroke, 100 percent, a stroke outside the view, attached or not").toEqual([(JSON.parse(INK) as { strokes: unknown[] }).strokes.length, 1, true, opts.attach ? 1 : 0]);
		const r = await page.evaluate(a => (window as any).rubber.rub(...a), [opts.how ?? "fingers", opts.late ?? false, 700, opts.out ?? false]) as any;
		console.info(`RUB ${name} | ${JSON.stringify({ ...r, unseen: r.unseen.length })}`);
		expect(errors, "page errors").toEqual([]);
		return r;
	} finally { await page.close(); }
}
const whole = (r: any): void => expect([r.undone, r.missing, r.changed, r.added], "after one undo: missing, changed, new").toEqual([true, 0, 0, 0]);

describe("the eraser right after a zoom out, on ink the old view did not show", () => {
	for (const [name, opts] of [["whole strokes", {}], ["part of a stroke", { whole: false }], ["after a zoom by the zoom bar", { how: "bar" }],
		["after 100, 80, 90, 57 percent, each begun before the ink of the one before", { how: "third" }], ["at 1.5 px a point", { scale: 1.5 }], ["at 2 px a point", { scale: 2 }]] as const) it(`${name}: nothing goes unseen, and the held eraser brings the ink back and takes it`, async () => {
		const r = await rub(name, opts);
		expect([r.gap, r.shown], "premise: the ink there is not on the screen when the eraser lands").toEqual([true, 0]);
		expect(r.unseen, "strokes that went while not on the screen").toEqual([]);
		expect(r.inkBack, "the ink is back").not.toBeNull();
		expect(r.inkBack, "while the eraser is down").toBeLessThan(r.up);
		expect(r.firstGone, "and the same contact takes it").not.toBeNull();
		whole(r);
	}, 120_000);

	for (const [name, opts] of [["whole strokes", {}], ["part of a stroke", { whole: false }]] as const) it(`down on shown ink at the old view's edge, then a step outward a frame, ${name}: nothing goes unseen`, async () => {
		const r = await rub(`outward, ${name}`, { ...opts, out: true });
		expect([r.gap, r.way, r.shown > 0, r.nextShown], "premise: the first place shown, the next one not").toEqual([true, true, true, 0]);
		expect(r.goneAtFirst, "the shown stroke goes at the first touch").toBeGreaterThan(0);
		expect(r.unseen, "strokes that went while not on the screen").toEqual([]);
		whole(r);
	}, 120_000);

	it("ten times: from the touch to the ink", async () => {
		const ms: number[] = [];
		for (let i = 0; i < 10; i++) {
			const r = await rub(`time ${i + 1}`);
			expect([r.gap, r.inkBack !== null], "premise: a gap, and the ink back in it").toEqual([true, true]);
			ms.push(r.inkBack);
		}
		console.info(`TOUCH TO INK, ms: ${ms.sort((a, b) => a - b).join(", ")}`);
	}, 400_000);

	it("2.5 s after the zoom: the first touch takes the stroke, as ever", async () => {
		const r = await rub("late", { late: true });
		expect([r.gap, r.shown > 0], "premise: the ink is on the screen").toEqual([false, true]);
		expect(r.goneAtFirst, "at the first touch").toBeGreaterThan(0);
		expect(r.unseen).toEqual([]);
		whole(r);
	}, 120_000);

	it("attached ink is on the screen all along: the first touch takes it", async () => {
		const r = await rub("attached", { attach: true });
		expect(r.goneAtFirst, "at the first touch").toBeGreaterThan(0);
		expect(r.unseen).toEqual([]);
		whole(r);
	}, 120_000);
});
