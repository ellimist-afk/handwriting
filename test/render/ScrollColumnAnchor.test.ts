import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";

const VISIBLE_PX = 0.5;

const READABLE_LINE_WIDTH_CSS = `
body { --file-line-width: 700px; }
.markdown-source-view.mod-cm6 .cm-sizer{display:flex;flex-direction:column;align-items:stretch;width:100%;min-height:100%}
.markdown-source-view.mod-cm6 .cm-contentContainer{flex:1 1 auto;display:flex;align-items:stretch;overflow-x:visible}
.markdown-source-view.mod-cm6 .cm-content{flex-basis:unset!important;width:0;min-height:unset}
.markdown-source-view.mod-cm6.is-readable-line-width .cm-sizer {
  max-width: var(--file-line-width);
  margin-left: auto;
  margin-right: auto;
}
.markdown-source-view.mod-cm6.is-readable-line-width .cm-content {
  max-width: var(--file-line-width);
}
.markdown-source-view.mod-cm6.is-readable-line-width .cm-line {
  max-width: var(--file-line-width);
}
.markdown-source-view.mod-cm6.is-readable-line-width .cm-line.HyperMD-table-row {
  max-width: 100%;
}
`;

declare const process: { env: Record<string, string | undefined> };
let browser: Browser, script: string;
const report: unknown[] = [];

beforeAll(async () => {
	const b = await build({
		entryPoints: [fileURLToPath(new URL("./scrollColumnAnchorPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) },
	});
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);

afterAll(async () => {
	await browser?.close();
	if (process.env.HW_SCROLL_ANCHOR) writeFileSync(process.env.HW_SCROLL_ANCHOR, JSON.stringify(report, null, 1));
});

async function run(readable: boolean, plant: "none" | "scrollbar" | "recentre") {
	const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: 2 });
	try {
		const errors: string[] = [];
		page.on("pageerror", e => errors.push(e.message));
		await page.setContent('<!doctype html><body style="margin:0"></body>');
		await page.addStyleTag({
			content:
				css +
				readFileSync(fileURLToPath(new URL("./noteViewportCamera.css", import.meta.url)), "utf8") +
				READABLE_LINE_WIDTH_CSS,
		});
		await page.addScriptTag({ content: script });
		const r = await page.evaluate(
			a => (window as any).scrollColumnAnchor.run(a.readable, a.plant),
			{ readable, plant }
		);
		expect(errors, `page errors: ${errors.join(" | ")}`).toEqual([]);
		report.push(r);
		return r;
	} finally {
		await page.close();
	}
}

it("ink stays on the column through a scroll, and when the column recentres", async () => {
	const base = await run(true, "none");
	const scrollbar = await run(true, "scrollbar");
	const recentre = await run(true, "recentre");

	const row = (r: any) =>
		`  ${String(r.plant).padEnd(10)} off=${String(r.offFrames).padEnd(4)} maxOffBy=${r.maxOffBy.toFixed(2).padEnd(8)} ` +
		`endsOff=${String(r.endsOff).padEnd(6)} columnXs=${JSON.stringify(r.columnXs)} ` +
		`clientWidths=${JSON.stringify(r.clientWidths)} sizerLefts=${JSON.stringify(r.sizerLefts)}`;

	// eslint-disable-next-line no-console
	console.log("\nink vs column\n" + [base, scrollbar, recentre].map(row).join("\n") + "\n");

	for (const r of [base, scrollbar, recentre]) {
		expect(r.strokes, `no stroke committed in plant=${r.plant}`).toBe(2);
		expect(r.scrolled, `plant=${r.plant} never scrolled`).toBe(true);
		expect(
			r.sizerCentred,
			`plant=${r.plant}: the sizer is not centred, so readable line width is not in effect. sizerLefts=${JSON.stringify(r.sizerLefts)}`
		).toBe(true);
	}

	for (const r of [base, scrollbar, recentre]) {
		expect(
			r.detectorProves,
			`detector blind in plant=${r.plant}: a planted 10px displacement read back as ${r.detectorProves}. ` +
				`Every zero in this file is void until this passes.`
		).toBeCloseTo(10 * r.probeScale, 1);
	}

	expect(
		scrollbar.columnXs.length,
		`the scrollbar plant did not move the column: ${JSON.stringify(scrollbar.columnXs)}. ` +
			`overflow-y:scroll is inert under headless Chromium's overlay scrollbars; padding-right is what reproduces a classic scrollbar.`
	).toBeGreaterThan(1);
	expect(
		recentre.columnXs.length,
		`not exercised: the recentre plant (pane narrowed below the held width) did not move the column: ${JSON.stringify(recentre.columnXs)}`
	).toBeGreaterThan(1);

	for (const r of [base, scrollbar, recentre]) {
		expect(
			r.offFrames,
			`plant=${r.plant} displaced ink off the column by up to ${r.maxOffBy}px over ${r.offFrames} frames ` +
				`(columns seen: ${JSON.stringify(r.columnXs)})`
		).toBe(0);
	}
}, 240_000);
