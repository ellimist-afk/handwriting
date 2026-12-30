import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type { AncestorNote, Capture, LawProbe, ResyncMode, SyncState } from "./cameraPage";

const here = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));

const MINIMAL_CSS = readFileSync(here("./fixtures/minimal-9.0.2-theme.css"), "utf8");

const APP_CSS = `
*, *::before, *::after { box-sizing: border-box; }
html { font-size: 16px; }
body {
  margin: 0;
  font-size: var(--font-text-size);
  --font-text-size: 16px;
  --editor-font-size: 16px;
  --font-text: sans-serif;
  --font-interface: sans-serif;
  --font-monospace: monospace;
  --size-4-1: 4px;  --size-4-2: 8px;  --size-4-3: 12px; --size-4-4: 16px;
  --size-4-5: 20px; --size-4-6: 24px; --size-4-8: 32px; --size-4-9: 36px;
  --size-4-12: 48px; --size-4-18: 72px;
  --size-2-1: 2px; --size-2-2: 4px; --size-2-3: 6px;
  --file-line-width: 700px;
  --file-margins: var(--size-4-8);
  --p-spacing: 1rem;
  --background-primary: #ffffff;
  --background-secondary: #f2f3f5;
  --background-modifier-border: #dcddde;
  --text-normal: #1f1f1f;
  --text-muted: #6a6a6a;
  --text-faint: #999999;
  --text-accent: #705dcf;
  --interactive-accent: #7b6cd9;
  --text-selection: rgba(0,0,0,0.1);
  --border-width: 1px;
  --gutter-background: transparent;
}

.app-container, .horizontal-main-container, .workspace, .workspace-split,
.workspace-tabs, .workspace-tab-container, .workspace-leaf {
  display: flex; flex-direction: column; min-width: 0;
}
.workspace-leaf-content { display: flex; flex-direction: column; }
.view-content { display: flex; flex-direction: column; flex-grow: 1; min-height: 0; }
.markdown-source-view { flex-grow: 1; min-height: 0; }
.markdown-source-view.mod-cm6 .cm-sizer { flex-grow: 1; }

.cm-editor { display: flex; flex-direction: column; height: 100%; position: relative; }
.cm-scroller {
  display: flex; align-items: flex-start; flex-grow: 1;
  overflow-x: auto; overflow-y: auto; position: relative;
  line-height: 1.5;
}
.cm-sizer { position: relative; }
.cm-content {
  display: block; margin: 0; padding: 4px 0; outline: none;
  min-height: 100%; white-space: pre;
}
.cm-lineWrapping { white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere; }
.cm-line { display: block; padding: 0 2px 0 6px; }

.markdown-source-view.mod-cm6 .cm-scroller { padding: var(--file-margins); }
.markdown-source-view.mod-cm6 .cm-content { padding: 0; }
`;

const STOCK_CSS = `
.markdown-source-view.mod-cm6.is-readable-line-width .cm-content {
  max-width: var(--file-line-width);
  margin: 0 auto;
}
`;

let bundled: string | null = null;

async function pageBundle(): Promise<string> {
	if (bundled) return bundled;
	const out = await build({
		entryPoints: [here("./cameraPage.ts")],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
	});
	const file = out.outputFiles[0];
	if (!file) throw new Error("esbuild produced no output for cameraPage.ts");
	bundled = file.text;
	return bundled;
}

type Theme = "minimal" | "stock";

interface OpenOptions {
	theme: Theme;
	paneWidth: number;
	fontPx?: number;
	rootFontPx?: number;
	readable?: boolean;
	linePaddingPx?: number;
}

async function openCameraPage(ctx: BrowserContext, opts: OpenOptions): Promise<Page> {
	const page = await ctx.newPage();
	await page.setContent("<!doctype html><meta charset=utf-8><title>camera scale</title>");
	await page.addStyleTag({ content: APP_CSS });
	await page.addStyleTag({ content: opts.theme === "minimal" ? MINIMAL_CSS : STOCK_CSS });
	if (opts.linePaddingPx !== undefined) {
		await page.addStyleTag({
			content: `.cm-line { padding-left: ${opts.linePaddingPx}px; padding-right: ${opts.linePaddingPx}px; }`,
		});
	}
	await page.addScriptTag({ content: await pageBundle() });
	await page.evaluate((o) => {
		window.__hwcam.build();
		if (o.rootFontPx !== undefined) window.__hwcam.setRootFontPx(o.rootFontPx);
		if (o.fontPx !== undefined) window.__hwcam.setEditorFontPx(o.fontPx);
		window.__hwcam.setPaneWidth(o.paneWidth);
		window.__hwcam.setReadable(o.readable ?? true);
		window.__hwcam.syncBand();
	}, {
		paneWidth: opts.paneWidth,
		fontPx: opts.fontPx,
		rootFontPx: opts.rootFontPx,
		readable: opts.readable,
	});
	return page;
}

const capture = (page: Page): Promise<Capture> => page.evaluate(() => window.__hwcam.capture());

const probe = (page: Page, cap: Capture, mode: ResyncMode): Promise<LawProbe> =>
	page.evaluate((a) => window.__hwcam.probe(a.cap, a.mode), { cap, mode });

const sync = (page: Page): Promise<SyncState> => page.evaluate(() => window.__hwcam.sync());

const ancestors = (page: Page): Promise<AncestorNote[]> =>
	page.evaluate(() => window.__hwcam.ancestorTransforms());

const displacement = (page: Page): Promise<ReturnType<Window["__hwcam"]["displacement"]>> =>
	page.evaluate(() => window.__hwcam.displacement());

const round = (n: number, dp = 4): number => Math.round(n * 10 ** dp) / 10 ** dp;

const PERTURBATIONS = {
	"readable off": (page: Page) => page.evaluate(() => window.__hwcam.setReadable(false)),
	"readable off+on": (page: Page) =>
		page.evaluate(() => {
			window.__hwcam.setReadable(false);
			window.__hwcam.setReadable(true);
		}),
	"pane narrowed 1400->900": (page: Page) =>
		page.evaluate(() => window.__hwcam.setPaneWidth(900)),
	"pane widened 1400->1700": (page: Page) =>
		page.evaluate(() => window.__hwcam.setPaneWidth(1700)),
	"pane narrowed to 700 (88% binds)": (page: Page) =>
		page.evaluate(() => window.__hwcam.setPaneWidth(700)),
} as const;

let browser: Browser;
beforeAll(async () => {
	browser = await chromium.launch();
});
afterAll(async () => {
	await browser?.close();
});

const DEVICE_SCALES = [1, 1.25, 1.5, 2] as const;
const FONT_SIZES = [14, 16, 20] as const;

const SUBPIXEL = 0.1;

describe("fixture preconditions: this really is Minimal's geometry", () => {
	it("`.cm-content` is full width and the column is the line, centred inside it", async () => {
		const ctx = await browser.newContext({ viewport: { width: 1800, height: 1000 } });
		const page = await openCameraPage(ctx, { theme: "minimal", paneWidth: 1400 });
		const s = await sync(page);
		const d = await displacement(page);
		await ctx.close();

		// eslint-disable-next-line no-console
		console.log("Minimal precondition:", JSON.stringify({ ...s, M: round(d.M) }));

		expect(s.contentWidth).toBeCloseTo(1400, 1);
		expect(s.lineWidth).toBeCloseTo(640, 1);
		expect(s.lineLeft - s.contentLeft).toBeCloseTo(380, 1);
		expect(s.origin).toBeCloseTo(s.lineLeft, 1);
	});

	it("stock Obsidian narrows `.cm-content` itself, so the shift is zero there", async () => {
		const ctx = await browser.newContext({ viewport: { width: 1800, height: 1000 } });
		const page = await openCameraPage(ctx, { theme: "stock", paneWidth: 1400 });
		const d = await displacement(page);
		await ctx.close();

		expect(d.contentWidth).toBeCloseTo(700, 1);
		expect(round(d.M, 2)).toBe(0);
	});
});

describe("Q1: nothing in Minimal puts a scale between the overlay and the column", () => {
	it("no ancestor of the overlay carries a transform, zoom, scale or contain", async () => {
		const ctx = await browser.newContext({ viewport: { width: 1800, height: 1000 } });
		const page = await openCameraPage(ctx, { theme: "minimal", paneWidth: 1400 });
		const notes = await ancestors(page);
		await ctx.close();

		// eslint-disable-next-line no-console
		console.log(
			"ancestor sweep (overlay -> html):\n" +
				notes
					.map(
						(n) =>
							`  ${n.tag}.${n.cls}  transform=${n.transform} zoom=${n.zoom} ` +
							`scale=${n.scale} contain=${n.contain} ratio=${n.ratio === null ? "n/a" : round(n.ratio, 6)}`
					)
					.join("\n")
		);

		for (const n of notes) {
			expect(n.transform, `${n.tag}.${n.cls} transform`).toBe("none");
			expect(n.zoom, `${n.tag}.${n.cls} zoom`).toBe("1");
			expect(n.scale, `${n.tag}.${n.cls} scale`).toBe("none");
			expect(n.contain, `${n.tag}.${n.cls} contain`).toBe("none");
		}
	});

	for (const dsf of DEVICE_SCALES) {
		for (const fontPx of FONT_SIZES) {
			it(`cssScale is 1 and matches the column's own ratio at dpr ${dsf}, font ${fontPx}px`, async () => {
				const ctx = await browser.newContext({
					viewport: { width: 1800, height: 1000 },
					deviceScaleFactor: dsf,
				});
				const page = await openCameraPage(ctx, {
					theme: "minimal",
					paneWidth: 1400,
					fontPx,
				});
				const dpr = await page.evaluate(() => window.devicePixelRatio);
				const s = await sync(page);
				await ctx.close();

				expect(dpr).toBeCloseTo(dsf, 6);

				// eslint-disable-next-line no-console
				console.log(
					`dpr ${dsf} font ${fontPx}: cssScale=${round(s.cssScale, 8)} ` +
						`overlay ${round(s.overlayVisualWidth, 4)}/${s.overlayLayoutWidth} ` +
						`line ${round(s.lineWidth, 4)}/${s.lineLayoutWidth} ` +
						`fontPx=${s.fontPx} origin=${round(s.origin, 3)}`
				);

				expect(s.cssScale).toBeCloseTo(1, 6);
				expect(s.lineWidth / s.lineLayoutWidth).toBeCloseTo(s.cssScale, 3);
				expect(s.fontPx).toBeCloseTo(fontPx, 3);
			});
		}
	}
});

describe("Q1: the paint law puts ink back on its word after every perturbation", () => {
	for (const dsf of DEVICE_SCALES) {
		for (const fontPx of FONT_SIZES) {
			it(`law holds through all perturbations at dpr ${dsf}, font ${fontPx}px`, async () => {
				const ctx = await browser.newContext({
					viewport: { width: 1800, height: 1000 },
					deviceScaleFactor: dsf,
				});
				const rows: string[] = [];
				for (const [name, apply] of Object.entries(PERTURBATIONS)) {
					const page = await openCameraPage(ctx, {
						theme: "minimal",
						paneWidth: 1400,
						fontPx,
					});
					const cap = await capture(page);
					await apply(page);
					const after = await probe(page, cap, "full");
					await page.close();
					rows.push(
						`  ${name.padEnd(24)} err=${round(after.error, 4)
							.toString()
							.padStart(9)}  origin ${round(after.before.origin, 2)} -> ${round(after.after.origin, 2)}` +
							`  scale ${round(after.before.scale, 4)} -> ${round(after.after.scale, 4)}`
					);
					expect(
						Math.abs(after.error),
						`dpr ${dsf} font ${fontPx}: ${name}`
					).toBeLessThan(SUBPIXEL);
				}
				await ctx.close();
				// eslint-disable-next-line no-console
				console.log(`law, dpr ${dsf} font ${fontPx}px:\n${rows.join("\n")}`);
			});
		}
	}

	it("the law is not vacuous: without a re-sync the same perturbations displace ink", async () => {
		const ctx = await browser.newContext({ viewport: { width: 1800, height: 1000 } });
		const rows: string[] = [];
		let worst = 0;
		for (const [name, apply] of Object.entries(PERTURBATIONS)) {
			const page = await openCameraPage(ctx, { theme: "minimal", paneWidth: 1400 });
			const cap = await capture(page);
			await apply(page);
			const stale = await probe(page, cap, "none");
			await page.close();
			rows.push(`  ${name.padEnd(24)} stale err=${round(stale.error, 3)}`);
			worst = Math.max(worst, Math.abs(stale.error));
		}
		await ctx.close();
		// eslint-disable-next-line no-console
		console.log(`stale camera (no re-sync), dpr 1 font 16px:\n${rows.join("\n")}`);

		expect(worst).toBeGreaterThan(10);
	});

	it("stock Obsidian: the same perturbations, the same exactness", async () => {
		const ctx = await browser.newContext({ viewport: { width: 1800, height: 1000 } });
		const rows: string[] = [];
		for (const [name, apply] of Object.entries(PERTURBATIONS)) {
			const page = await openCameraPage(ctx, { theme: "stock", paneWidth: 1400 });
			const cap = await capture(page);
			await apply(page);
			const after = await probe(page, cap, "full");
			await page.close();
			rows.push(`  ${name.padEnd(32)} err=${round(after.error, 4)}`);
			expect(Math.abs(after.error), `stock: ${name}`).toBeLessThan(SUBPIXEL);
		}
		await ctx.close();
		// eslint-disable-next-line no-console
		console.log(`law under stock Obsidian, dpr 1 font 16px:\n${rows.join("\n")}`);
	});
});

describe("Q1: a font-size change is a reflow, and the camera models it as a zoom", () => {
	for (const pad of [0, 6, 24]) {
		it(`residual is padding*(fontZoom-1) with a ${pad}px line inset, both themes`, async () => {
			const ctx = await browser.newContext({ viewport: { width: 1800, height: 1000 } });
			const rows: string[] = [];
			for (const theme of ["minimal", "stock"] as const) {
				for (const to of [20, 13]) {
					const page = await openCameraPage(ctx, {
						theme,
						paneWidth: 1400,
						fontPx: 16,
						linePaddingPx: pad,
					});
					const cap = await capture(page);
					await page.evaluate((px) => window.__hwcam.setEditorFontPx(px), to);
					const after = await probe(page, cap, "full");
					await page.close();

					expect(after.before.linePaddingLeft).toBeCloseTo(pad, 3);
					expect(after.after.fontPx).toBeCloseTo(to, 3);
					expect(after.after.fontZoom).toBeCloseTo(to / 16, 4);
					const predicted = pad * (after.after.fontZoom - 1);
					rows.push(
						`  ${theme.padEnd(8)} 16->${to}px  fontZoom=${round(after.after.fontZoom, 4)}` +
							`  err=${round(after.error, 4)}  closed form=${round(predicted, 4)}`
					);
					expect(after.error, `${theme} 16->${to} pad ${pad}`).toBeCloseTo(predicted, 3);
				}
			}
			await ctx.close();
			// eslint-disable-next-line no-console
			console.log(`font-zoom residual, ${pad}px line inset:\n${rows.join("\n")}`);
		});
	}

	it("the residual is theme-independent: Minimal and stock give the same number", async () => {
		const ctx = await browser.newContext({ viewport: { width: 1800, height: 1000 } });
		const errs: number[] = [];
		for (const theme of ["minimal", "stock"] as const) {
			const page = await openCameraPage(ctx, {
				theme,
				paneWidth: 1400,
				fontPx: 16,
				linePaddingPx: 6,
			});
			const cap = await capture(page);
			await page.evaluate(() => window.__hwcam.setEditorFontPx(20));
			const after = await probe(page, cap, "full");
			await page.close();
			errs.push(after.error);
		}
		await ctx.close();
		const [minimal, stock] = errs;
		if (minimal === undefined || stock === undefined) throw new Error("row missing");
		// eslint-disable-next-line no-console
		console.log(`font 16->20, 6px inset: minimal ${round(minimal, 4)}px, stock ${round(stock, 4)}px`);
		expect(minimal).toBeCloseTo(stock, 6);
	});
});

describe("Q1: `syncCamera` alone re-measures cssScale but not the font zoom", () => {
	it("syncCamera alone keeps ink on its word after a font-size change", async () => {
		const ctx = await browser.newContext({ viewport: { width: 1800, height: 1000 } });
		const page = await openCameraPage(ctx, {
			theme: "minimal",
			paneWidth: 1400,
			linePaddingPx: 0,
		});
		const cap = await capture(page);
		await page.evaluate(() => window.__hwcam.setEditorFontPx(20));
		const after = await probe(page, cap, "syncOnly");
		await ctx.close();

		expect(Math.abs(after.error)).toBeLessThan(SUBPIXEL);
	});

	it("the same change through `handleResize` + `syncCamera` is exact, and the gap is measured", async () => {
		const ctx = await browser.newContext({ viewport: { width: 1800, height: 1000 } });

		const stalePage = await openCameraPage(ctx, {
			theme: "minimal",
			paneWidth: 1400,
			linePaddingPx: 0,
		});
		const staleCap = await capture(stalePage);
		await stalePage.evaluate(() => window.__hwcam.setEditorFontPx(20));
		const stale = await probe(stalePage, staleCap, "syncOnly");
		await stalePage.close();

		const fullPage = await openCameraPage(ctx, {
			theme: "minimal",
			paneWidth: 1400,
			linePaddingPx: 0,
		});
		const fullCap = await capture(fullPage);
		await fullPage.evaluate(() => window.__hwcam.setEditorFontPx(20));
		const full = await probe(fullPage, fullCap, "full");
		await fullPage.close();
		await ctx.close();

		// eslint-disable-next-line no-console
		console.log(
			`font 16->20 at 1400px pane, 0px line inset: syncCamera-only err=${round(stale.error, 3)}px ` +
				`(scale stayed ${round(stale.after.scale, 4)}), handleResize+syncCamera err=${round(full.error, 4)}px ` +
				`(scale ${round(full.after.scale, 4)})`
		);

		expect(Math.abs(full.error)).toBeLessThan(SUBPIXEL);
		expect(Math.abs(stale.error)).toBeLessThan(SUBPIXEL);
		expect(stale.after.origin).toBeCloseTo(full.after.origin, 3);
		expect(stale.after.scale).toBeCloseTo(full.after.scale, 6);
	});
});

describe("Q2: the one-time shift table for pre-1.4.9 ink under Minimal", () => {
	const PANE_WIDTHS = [800, 1000, 1200, 1400, 1600] as const;

	it("M = contentOriginLeft - .cm-content.left, by pane width", async () => {
		const ctx = await browser.newContext({ viewport: { width: 2000, height: 1000 } });
		const rows: { pane: number; contentWidth: number; colWidth: number; M: number }[] = [];
		for (const pane of PANE_WIDTHS) {
			const page = await openCameraPage(ctx, { theme: "minimal", paneWidth: pane });
			const d = await displacement(page);
			await page.close();
			rows.push({
				pane,
				contentWidth: round(d.contentWidth, 2),
				colWidth: round(d.lineWidth, 2),
				M: round(d.M, 2),
			});
		}
		await ctx.close();

		// eslint-disable-next-line no-console
		console.log(
			"one-time shift under Minimal 9.0.2 defaults (root 16px, --line-width 40rem):\n" +
				"  pane   .cm-content   column    M (px, ink sits this far RIGHT of its word)\n" +
				rows
					.map(
						(r) =>
							`  ${String(r.pane).padStart(4)}   ${String(r.contentWidth).padStart(9)}   ` +
							`${String(r.colWidth).padStart(6)}   ${String(r.M).padStart(6)}`
					)
					.join("\n")
		);

		for (const r of rows) expect(r.contentWidth).toBeCloseTo(r.pane, 1);

		for (const r of rows) {
			expect(r.colWidth).toBeCloseTo(640, 1);
			expect(r.M).toBeCloseTo((r.pane - 640) / 2, 1);
			expect(r.M).toBeCloseTo((r.contentWidth - r.colWidth) / 2, 1);
		}
		for (let i = 1; i < rows.length; i++) {
			const prev = rows[i - 1];
			const cur = rows[i];
			if (!prev || !cur) throw new Error("row missing");
			expect(cur.M).toBeGreaterThan(prev.M);
		}
	});

	it("with Readable line length OFF there is no shift at all", async () => {
		const ctx = await browser.newContext({ viewport: { width: 1800, height: 1000 } });
		const page = await openCameraPage(ctx, {
			theme: "minimal",
			paneWidth: 1400,
			readable: false,
		});
		const d = await displacement(page);
		await ctx.close();

		// eslint-disable-next-line no-console
		console.log(`readable OFF at 1400px: column ${round(d.lineWidth, 2)}  M ${round(d.M, 2)}`);

		expect(round(d.M, 2)).toBe(0);
	});

	it("below 727px of pane, `--max-width: 88%` binds and M becomes 6% of the pane", async () => {
		const ctx = await browser.newContext({ viewport: { width: 1200, height: 1000 } });
		const rows: string[] = [];
		for (const pane of [500, 600, 700]) {
			const page = await openCameraPage(ctx, { theme: "minimal", paneWidth: pane });
			const d = await displacement(page);
			await page.close();
			rows.push(`  pane ${pane}: column ${round(d.lineWidth, 2)}  M ${round(d.M, 2)}`);
			expect(d.lineWidth).toBeCloseTo(pane * 0.88, 1);
			expect(d.M).toBeCloseTo(pane * 0.06, 1);
		}
		await ctx.close();
		// eslint-disable-next-line no-console
		console.log(`narrow panes (88% binds):\n${rows.join("\n")}`);
	});

	it("the editor font size does not move M; the ROOT font size does", async () => {
		const ctx = await browser.newContext({ viewport: { width: 1800, height: 1000 } });
		const rows: string[] = [];

		for (const fontPx of FONT_SIZES) {
			const page = await openCameraPage(ctx, {
				theme: "minimal",
				paneWidth: 1400,
				fontPx,
			});
			const d = await displacement(page);
			await page.close();
			rows.push(`  editor font ${fontPx}px: column ${round(d.lineWidth, 2)}  M ${round(d.M, 2)}`);
			expect(d.M).toBeCloseTo(380, 1);
		}

		for (const rootPx of [12, 16, 20]) {
			const page = await openCameraPage(ctx, {
				theme: "minimal",
				paneWidth: 1400,
				rootFontPx: rootPx,
			});
			const d = await displacement(page);
			await page.close();
			rows.push(`  root font ${rootPx}px: column ${round(d.lineWidth, 2)}  M ${round(d.M, 2)}`);
			expect(d.lineWidth).toBeCloseTo(40 * rootPx, 1);
			expect(d.M).toBeCloseTo((1400 - 40 * rootPx) / 2, 1);
		}
		await ctx.close();
		// eslint-disable-next-line no-console
		console.log(`M against font sizes, 1400px pane:\n${rows.join("\n")}`);
	});
});
