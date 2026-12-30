import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright";
import { launch } from "./harness";

let browser: Browser;
let page: Page;

beforeAll(async () => {
	const bundle = await build({
		stdin: {
			contents: `
				import { drawTags } from "./pdf/PdfInkLink";
				import { drawLinkIcon, themeColours } from "./inline/AttachDecoration";
				window.paintTags = (count, reference) => {
					const canvas = document.createElement("canvas");
					canvas.width = 180;
					canvas.height = 100;
					const ctx = canvas.getContext("2d");
					const root = document.body;
					const c = { root, pageSize: new Map([[1, { wPt: 180, hPt: 100 }]]) };
					const cam = { x: 0, y: 0, zoom: 1 };
					const bbox = { x: 72, y: 60, width: 40, height: 22 };
					const strokes = Array.from({ length: count }, (_, i) => ({ id: String(i), bbox }));
					const links = strokes.map(s => ({ id: "tag" + s.id, page: 1, strokeIds: [s.id] }));
					if (reference) {
						for (let i = 0; i < count; i++) {
							drawLinkIcon(ctx, cam, { ...bbox, x: bbox.x + i * 12 }, themeColours(root).muted, 1, true);
						}
					} else drawTags(c, {}, ctx, cam, 1, strokes, links, [1, 0, 0, 1, 0, 0]);
					return [...ctx.getImageData(0, 0, canvas.width, canvas.height).data];
				};
			`,
			resolveDir: fileURLToPath(new URL("../../src", import.meta.url)),
		},
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) },
	});
	browser = await launch();
	page = await browser.newPage();
	await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
});

afterAll(async () => { await browser?.close(); });

for (const count of [1, 2]) {
	it(count === 1 ? "one PDF tag keeps its original pixels" : "both PDF tags paint side by side on coincident ink", async () => {
		const pixels = await page.evaluate(n => {
			const paint = (window as unknown as { paintTags(n: number, reference: boolean): number[] }).paintTags;
			const actual = paint(n, false), wanted = paint(n, true);
			return { ink: actual.some(Boolean), differences: actual.filter((v, i) => wanted[i] !== v).length };
		}, count);
		expect(pixels.ink).toBe(true);
		expect(pixels.differences).toBe(0);
	});
}
