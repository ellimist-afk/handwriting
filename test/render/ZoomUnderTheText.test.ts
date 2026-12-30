import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Mount, Read } from "./regularNoteRoomPage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
let script = "", browser: Browser;
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./regularNoteRoomPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);
afterAll(async () => { await browser?.close(); });

const call = <T = Read>(p: Page, m: string, ...a: unknown[]): Promise<T> => p.evaluate(([m, a]) => (window as any).room[m](...a), [m, a] as const) as Promise<T>;
const PANE = 720, LINES = 300;
const KINDS: [string, NonNullable<Mount["blocks"]>][] = [["a table just out of sight", [[262, "table"]]], ["a picture", [[270, "picture"]]], ["a handwriting block", [[270, "ink"]]], ["no block", []]];
const ZOOMS: [number, number, number][] = [[1.5, 1, 200], [1.5, 1, 40], [1, 0.6, 200], [0.6, 1, 260]];
const WAYS: Record<string, (p: Page, to: number) => Promise<Read>> = { "two fingers": (p, to) => call(p, "pinch", to), "the zoom bar": (p, to) => call(p, "bar", to), "Ctrl and the wheel": (p, to) => call(p, "ctrlWheel", to, "mouse") };

async function strays(blocks: Mount["blocks"], from: number, to: number, y: number): Promise<Record<string, number>> {
	const out: Record<string, number> = {};
	for (const [way, zoom] of Object.entries(WAYS)) {
		const page = await browser.newPage({ viewport: { width: 960, height: 960 } }), errors: string[] = [];
		try {
			page.on("pageerror", e => errors.push(e.message.slice(0, 200)));
			await page.setContent('<!doctype html><body class="theme-light"></body>');
			await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + "body{margin:0;background:#fff;overflow:hidden}" });
			await page.addScriptTag({ content: script });
			await call(page, "mount", { lines: LINES, inkTo: 300, paneH: PANE, wrap: true, blocks } satisfies Mount);
			if (from !== 1) await call(page, "bar", from);
			await call(page, "bring", (blocks?.[0]?.[0] ?? 262) + 2, PANE / 2);
			await call(page, "bring", LINES, y);
			const before = await call<number>(page, "stands", LINES);
			expect(Math.abs(before - y), "premise: the last line is where the walk begins").toBeLessThan(6);
			expect((await zoom(page, to)).k, "premise: the zoom").toBeCloseTo(to, 3);
			const due = PANE / 2 - (PANE / 2 - before) * to / from;
			out[way] = Math.round((await call<number>(page, "stands", LINES) - due) * 10) / 10;
			expect(errors).toEqual([]);
		} finally { await page.close(); }
	}
	return out;
}

for (const [what, blocks] of KINDS) describe(`the last line in the upper half of the pane, a zoom around its middle: ${what}`, () => {
	it.each(ZOOMS)("from %d to %d, the last line %d px under the pane's top", async (from, to, y) => {
		const off = await strays(blocks, from, to, y);
		expect(Object.entries(off).filter(([, px]) => Math.abs(px) > 2), `how far the last line stands from its place, px: ${JSON.stringify(off)}`).toEqual([]);
	}, 120_000);
});
