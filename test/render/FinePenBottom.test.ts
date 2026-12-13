// A pen stroke at the slider's bottom paints one width wet and settled at 800% zoom, device scale 2.
import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";

let browser: Browser, script: string;

beforeAll(async () => {
	const built = await build({
		entryPoints: [fileURLToPath(new URL("./finePenBottomPage.ts", import.meta.url))],
		bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) },
	});
	script = built.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
});
afterAll(async () => { await browser?.close(); });

it("the bottom pen size paints a quarter-of-the-old-bottom line, the same width wet and settled", async () => {
	const p = await browser.newPage({ viewport: { width: 700, height: 540 }, deviceScaleFactor: 2 });
	const errors: string[] = [];
	p.on("pageerror", e => errors.push(String(e)));
	try {
		await p.setContent("<!doctype html><body></body>");
		await p.addStyleTag({ content: css });
		await p.addScriptTag({ content: script });
		const res = await p.evaluate(() => (window as any).finePenRun());
		// eslint-disable-next-line no-console
		console.log(`\n===== fine pen at 800% =====\n${JSON.stringify(res, null, 1)}`);
		expect(errors, "page errors").toEqual([]);
		for (const r of [res.control, res.bottom]) {
			expect(r.zoom, `${r.label} zoom`).toBe(8);
			expect(r.dpr, `${r.label} dpr`).toBe(2);
			expect(r.strokeCount, `${r.label} strokes`).toBe(1);
			expect(r.wet, `${r.label}: no wet ink under the column before the lift`).toBeGreaterThan(0);
			expect(r.settled, `${r.label}: no settled ink under the column`).toBeGreaterThan(0);
		}
		expect(res.bottom.width, "stored width of the bottom stroke").toBeCloseTo(0.165, 6);
		const ratio = res.bottom.settled / res.control.settled;
		expect(ratio, `settled bottom/default thickness ${ratio.toFixed(4)}`).toBeGreaterThan(0.06);
		expect(ratio, `settled bottom/default thickness ${ratio.toFixed(4)}`).toBeLessThan(0.09);
		expect(Math.abs(res.bottom.wet - res.bottom.settled), `wet ${res.bottom.wet.toFixed(3)} vs settled ${res.bottom.settled.toFixed(3)} device px`).toBeLessThanOrEqual(0.5);
	} finally { await p.close(); }
}, 120_000);
