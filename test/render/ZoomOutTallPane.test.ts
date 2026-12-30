import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";
import { decodePng } from "./pngInk";

declare const process: { env: Record<string, string | undefined> };
const HOLE = process.env.HW_TALL_PLANT === "hole";
const root = fileURLToPath(new URL("../../", import.meta.url));
const WIDE = 940, HIGH = 1400, SCALE = 2, STROKES = 7;
const MOST_NEW = 4;
const MIDDLE = 180;
const STEPS = [...Array.from({ length: 10 }, (_, i) => 0.8 ** (i + 1)), 0.1, 1, 0.75, 0.5, 0.33, 1];

const PANE_CSS = `html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#fff!important}body{display:flex}
	.wiggle-host{position:relative;display:flex;flex:1;min-width:0;min-height:0;height:${HIGH}px;overflow:hidden}
	.wiggle-host .cm-editor{display:flex;flex:1;min-width:0;min-height:0;height:${HIGH}px;background:#fff!important}
	.wiggle-host .cm-scroller{flex:1;min-height:0;overflow:auto}.wiggle-host .cm-content{padding:8px 0!important}.wiggle-host .cm-line{padding:0;color:#000!important}
	.markdown-source-view.mod-cm6{height:100%;display:flex;flex-direction:column}.markdown-source-view.mod-cm6 .cm-editor{flex:1 1;min-height:0}.wiggle-host.markdown-source-view{height:${HIGH}px}
	.markdown-source-view.mod-cm6 .cm-sizer{display:flex;flex-direction:column;align-items:stretch;width:100%;min-height:100%}
	.markdown-source-view.mod-cm6 .cm-contentContainer{flex:1 1 auto;display:flex;align-items:stretch;overflow-x:visible}
	.markdown-source-view.mod-cm6 .cm-content{flex-basis:unset!important;width:0;min-height:unset}
	.cm-cursor,.cm-dropCursor{display:none!important}`;
const PAGE = `import "./zoomWigglePage"; import { inkCanvasReallocs, overlayForPath } from "../../src/inline/InkOverlay";
	let deep = 0, most = 0, made = 0;
	window.tall = {
		watch() { const o = overlayForPath("zoom-wiggle.md"), was = o.repaint; o.repaint = function (...a) { most = Math.max(most, ++deep); try { return was.apply(this, a); } finally { deep--; } }; },
		begin() { most = 0; made = inkCanvasReallocs(); },
		said: () => ({ most, made: inkCanvasReallocs() - made }),
		missing(hole) {
			const v = overlayForPath("zoom-wiggle.md").view, p = v.scrollDOM.getBoundingClientRect(), doc = v.state.doc, at = [];
			const has = new Set(Array.from(v.contentDOM.querySelectorAll(".cm-line"), e => doc.lineAt(v.posAtDOM(e)).number));
			for (let n = 1; n <= doc.lines; n++) { const b = v.lineBlockAt(doc.line(n).from), y = v.documentTop + b.top; if (y + b.height > p.top && y < p.bottom) at.push(n); }
			if (hole) has.delete(at[at.length >> 1]);
			return { at: at.length, not: at.filter(n => !has.has(n)).map(n => n - 1) };
		},
		async middle() {
			const v = overlayForPath("zoom-wiggle.md").view, s = v.scrollDOM, p = s.getBoundingClientRect(), b = v.lineBlockAt(v.state.doc.line(201).from);
			s.scrollLeft = 0; s.scrollTop += v.documentTop + b.top + b.height / 2 - (p.top + p.bottom) / 2;
			await window.wiggle.rest();
			const l = window.wiggle.line();
			s.scrollLeft += (l.x + ${MIDDLE} * l.k - (p.left + p.right) / 2) / l.k; s.scrollTop += (l.y - (p.top + p.bottom) / 2) / l.k;
			await window.wiggle.rest();
		},
	};`;

type Seen = { k: number; form: string; pane: { top: number; bottom: number; left: number; right: number }; lines: { n: number; top: number; height: number; left: number }[]; strokes: number };
let browser: Browser, bundle = "";
beforeAll(async () => {
	bundle = (await build({ stdin: { contents: PAGE, resolveDir: root + "test/render", loader: "js" }, bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: root + "test/render/iphoneObsidianStub.ts" } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, args: [`--force-device-scale-factor=${SCALE}`, `--window-size=${WIDE},${HIGH + 90}`, "--js-flags=--stack-size=400"] });
}, 180_000);
afterAll(() => browser?.close());

it("a pane 940 by 1,400 at screen scale 2: every step of the zoom bar shows the ink on its lines", async () => {
	const page = await (await browser.newContext({ viewport: null })).newPage(), errors: string[] = [], wrong: string[] = [], told: string[] = [];
	page.on("pageerror", e => errors.push(e.message.slice(0, 120)));
	const ask = <T>(on: "wiggle" | "tall", what: string, ...a: unknown[]): Promise<T> => page.evaluate(([on, what, a]) => (window as any)[on][what](...a), [on, what, a] as const) as Promise<T>;
	await page.setContent('<!doctype html><body class="theme-light" style="margin:0"></body>');
	await page.addStyleTag({ content: css });
	await page.addStyleTag({ content: PANE_CSS });
	await page.addScriptTag({ content: bundle });
	const mounted = await ask<{ canvas: boolean; dpr: number; strokes: number }>("wiggle", "mount", false, "plain");
	expect(mounted).toMatchObject({ canvas: true, dpr: SCALE, strokes: STROKES });
	const file = await ask<string[]>("wiggle", "kept");
	await ask("tall", "watch");
	for (const to of STEPS) {
		await ask("tall", "begin");
		const thrown = await ask("wiggle", "bar", to).then(() => "", (e: Error) => e.message.split("\n")[0]!.slice(0, 160));
		const said = await ask<{ most: number; made: number }>("tall", "said");
		const holes = await ask<{ at: number; not: number[] }>("tall", "missing", HOLE);
		expect(holes.at, "premise: lines stand at the pane's height").toBeGreaterThan(0);
		if (to === 1) await ask("tall", "middle");
		const at = await ask<Seen>("wiggle", "state"), d = decodePng(await page.screenshot());
		expect([Math.round(at.pane.right - at.pane.left), Math.round(at.pane.bottom - at.pane.top), at.form, at.lines.length], "the pane, the zoom's form at rest and the lines it draws").toEqual([WIDE, HIGH, "zoom", STROKES]);
		const blue = at.lines.map(l => {
			const x = Math.round((l.left + MIDDLE * at.k) * SCALE), y = Math.round((l.top + l.height / 2) * SCALE); let b = 0;
			for (let j = y - 1; j <= y + 1; j++) for (let i = x - 1; i <= x + 1; i++) { const p = (j * d.width + i) * d.channels; b = Math.max(b, d.px[p + 2]! - Math.max(d.px[p]!, d.px[p + 1]!)); }
			return b;
		});
		const shown = blue.filter(b => b >= 60).length, name = `${(to * 100).toFixed(2)} percent`, says = `${name}: ${shown} of ${STROKES} strokes on their lines, repaint ${said.most} deep, ${said.made} canvases made anew${holes.not.length ? `, ${holes.not.length} of ${holes.at} lines not drawn, the first ${holes.not[0]}` : ""}${thrown && `, ${thrown}`}${errors.length ? `, ${errors.length} errors: ${errors[0]}` : ""}`;
		told.push(`${says}, blue ${Math.min(...blue)} to ${Math.max(...blue)}`);
		if (shown < STROKES || holes.not.length || said.most > 2 || said.made > MOST_NEW || thrown || errors.length) wrong.push(says);
		errors.length = 0;
	}
	// eslint-disable-next-line no-console
	console.log(told.join("\n"));
	expect(wrong).toEqual([]);
	expect(await ask<string[]>("wiggle", "kept"), "the ink in the file").toEqual(file);
}, 240_000);
