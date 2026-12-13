/**
 * The PDF wet pair after a zoom that leaves its band the same box: a page bigger than the viewport keeps a band of the
 * viewport's size at the same scroll, so 200% to 800% gives the pair the same backing and band at a new page size. A held
 * selection's box is then its 100% size on screen, line and dashes, on the pen canvas's box; a stroke a zoom ended leaves
 * no wet pixel; the box is drawn once at the zoom and not again at a sync with nothing changed.
 *
 * The page (test/render/pdfLassoBoxPage.ts) runs the real controller; the box is read off the pair's own pixels.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright";
import { launch, stylesCss } from "./harness";

let browser: Browser, bundle: string;
beforeAll(async () => {
	const result = await build({
		entryPoints: [fileURLToPath(new URL("./pdfLassoBoxPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) },
	});
	bundle = result.outputFiles[0]!.text;
	browser = await launch();
});
afterAll(async () => {
	await browser?.close();
});

type Pt = { x: number; y: number };
type Ink = Array<{ page: number; a: Pt; b: Pt }>;

/** Two strokes at the top left of page 1: their box stays inside the band at 800% with the page unscrolled. */
const TOP_LEFT: Ink = [
	{ page: 1, a: { x: 20, y: 60 }, b: { x: 90, y: 60 } },
	{ page: 1, a: { x: 20, y: 100 }, b: { x: 90, y: 100 } },
];
const LOOP = { x: 8, y: 40, w: 100, h: 80 };
/** How far the box's line width on screen may be from its 100% width, css px. */
const LINE_TOL = 0.25;
/** How far a dash or a gap on screen may be from its 100% length, css px. */
const DASH_TOL = 0.5;

async function open(ink: Ink): Promise<Page> {
	const page = await browser.newPage({ viewport: { width: 700, height: 940 }, deviceScaleFactor: 1 });
	page.on("console", (m) => console.log(`page: ${m.text()}`));
	await page.setContent("<!doctype html><html><body style='margin:0'></body></html>");
	await page.addStyleTag({ content: stylesCss() });
	await page.addScriptTag({ content: bundle });
	await page.evaluate((k) => window.pdfLassoBox.open(k), ink);
	return page;
}

const st = (p: Page) => p.evaluate(() => window.pdfLassoBox.state());
const fit = (p: Page) => p.evaluate(() => window.pdfLassoBox.pairFit(1));

async function selected(p: Page): Promise<void> {
	await p.evaluate((r) => window.pdfLassoBox.lasso(1, r), LOOP);
	await p.evaluate(() => window.pdfLassoBox.quiet());
	expect((await st(p)).selected, "the loop picked both strokes").toBe(2);
}

type Measure = { line: number; dashOn: number | null; dashOff: number | null } | null;

/**
 * The box's top edge on screen, read off the overlay canvas (not the pen canvas) that has it: line width in css px
 * (alpha summed down a column band through the edge, times css px per backing px) and the median dash and gap along it.
 */
function measure(p: Page, scale: number): Promise<Measure> {
	return p.evaluate((z) => {
		const b = window.pdfLassoBox.bounds(1);
		if (!b) return null;
		const el = document.querySelector<HTMLElement>('div.page[data-page-number="1"]')!;
		const all = [...el.querySelectorAll<HTMLCanvasElement>(":scope > canvas.handwriting-pdf-ink")];
		const pen = el.querySelector<HTMLCanvasElement>(":scope > canvas.handwriting-pdf-ink");
		const pr = el.getBoundingClientRect();
		const median = (v: number[]): number | null => (v.length ? [...v].sort((a, c) => a - c)[Math.floor(v.length / 2)]! : null);
		for (const c of all) {
			if (c === pen || c.width === 0 || c.height === 0) continue;
			const ctx = c.getContext("2d");
			if (!ctx) continue;
			const rect = c.getBoundingClientRect();
			const kx = c.width / rect.width;
			const ky = c.height / rect.height;
			const toX = (css: number): number => Math.round((css + pr.left - rect.left) * kx);
			const toY = (css: number): number => Math.round((css + pr.top - rect.top) * ky);
			const x0 = Math.max(0, toX(b.x * z));
			const x1 = Math.min(c.width, toX((b.x + b.w) * z));
			const ry = toY(b.y * z);
			let row: boolean[] | null = null;
			let lineRow = ry;
			for (const dy of [0, -1, 1]) {
				const y = ry + dy;
				if (y < 0 || y >= c.height || x1 <= x0) continue;
				const d = ctx.getImageData(x0, y, x1 - x0, 1).data;
				const on: boolean[] = [];
				for (let i = 3; i < d.length; i += 4) on.push(d[i]! > 0);
				if (on.some(Boolean)) {
					row = on;
					lineRow = y;
					break;
				}
			}
			if (!row) continue;
			const runs: Array<[boolean, number]> = [];
			for (const v of row) {
				const last = runs[runs.length - 1];
				if (last && last[0] === v) last[1]++;
				else runs.push([v, 1]);
			}
			const inner = runs.slice(1, -1);
			const on = inner.filter((r) => r[0]).map((r) => r[1] / kx);
			const off = inner.filter((r) => !r[0]).map((r) => r[1] / kx);
			// The column band: 8 css px and at least one dash period (6 backing px) wide, 6 css px either side of the line's row.
			const cx = Math.max(0, toX((b.x + b.w / 2) * z));
			const cw = Math.max(1, Math.min(c.width - cx, Math.max(6, Math.round(8 * kx))));
			const y0 = Math.max(0, lineRow - Math.round(6 * ky));
			const y1 = Math.min(c.height, lineRow + Math.round(6 * ky) + 1);
			const col = ctx.getImageData(cx, y0, cw, y1 - y0).data;
			let cover = 0;
			for (let y = 0; y < y1 - y0; y++) {
				let a = 0;
				for (let x = 0; x < cw; x++) a = Math.max(a, col[(y * cw + x) * 4 + 3]!);
				cover += a / 255;
			}
			return { line: cover / ky, dashOn: median(on), dashOff: median(off) };
		}
		return null;
	}, scale);
}

function sameSize(label: string, m: Measure, at100: NonNullable<Measure>): void {
	expect(m, `${label}: the box is on screen`).not.toBeNull();
	const line = m!.line;
	expect(Math.abs(line - at100.line), `${label}: line ${line.toFixed(2)} css px against ${at100.line.toFixed(2)} at 100%`).toBeLessThanOrEqual(LINE_TOL);
	expect(m!.dashOn, `${label}: a dash`).not.toBeNull();
	expect(Math.abs(m!.dashOn! - at100.dashOn!), `${label}: dash ${m!.dashOn} css px against ${at100.dashOn} at 100%`).toBeLessThanOrEqual(DASH_TOL);
	expect(Math.abs(m!.dashOff! - at100.dashOff!), `${label}: gap ${m!.dashOff} css px against ${at100.dashOff} at 100%`).toBeLessThanOrEqual(DASH_TOL);
}

async function at100(p: Page): Promise<NonNullable<Measure>> {
	const m = await measure(p, 1);
	console.log("100%", JSON.stringify(m));
	expect(m, "the box is on screen at 100%").not.toBeNull();
	expect(m!.dashOn, "a dash at 100%").not.toBeNull();
	expect(m!.dashOff, "a gap at 100%").not.toBeNull();
	return m!;
}

describe("PDF lasso box after a zoom that keeps the band", () => {
	it("a selection held, zoom 200% then 800% with the page unscrolled: the box's line and dashes are their 100% size on screen, on the pen canvas's box", async () => {
		const p = await open(TOP_LEFT);
		try {
			await selected(p);
			const base = await at100(p);
			expect(await p.evaluate(() => window.pdfLassoBox.zoom(2)), "quiet after the zoom to 200%").toBe(true);
			const m2 = await measure(p, 2);
			console.log("200%", JSON.stringify(m2), JSON.stringify(await fit(p)));
			sameSize("200%", m2, base);
			expect(await p.evaluate(() => window.pdfLassoBox.zoom(8)), "quiet after the zoom to 800%").toBe(true);
			const m8 = await measure(p, 8);
			const f = await fit(p);
			console.log("800%", JSON.stringify(m8), JSON.stringify(f));
			sameSize("800%", m8, base);
			expect(f.seated, "pair on the page").toBe(true);
			expect(f.sameBox, `pair ${f.pair} vs pen ${f.pen}`).toBe(true);
			expect(f.sameBacking, `pair ${f.pair} vs pen ${f.pen}`).toBe(true);
		} finally {
			await p.close();
		}
	});

	it("a selection held, zoom to 200%, scroll, then 800%: the box's line and dashes are their 100% size on screen, on the pen canvas's box", async () => {
		const p = await open(TOP_LEFT);
		try {
			await selected(p);
			const base = await at100(p);
			expect(await p.evaluate(() => window.pdfLassoBox.zoom(2)), "quiet after the zoom to 200%").toBe(true);
			await p.evaluate(async () => {
				const s = document.querySelector<HTMLElement>(".pdfViewer")!;
				s.scrollLeft = 96;
				s.scrollTop = 160;
				await window.pdfLassoBox.syncOnce();
				await window.pdfLassoBox.quiet();
			});
			expect(await p.evaluate(() => window.pdfLassoBox.zoom(8)), "quiet after the zoom to 800%").toBe(true);
			const m8 = await measure(p, 8);
			const f = await fit(p);
			const scroll = await p.evaluate(() => {
				const s = document.querySelector<HTMLElement>(".pdfViewer")!;
				return [s.scrollLeft, s.scrollTop];
			});
			console.log("800% scrolled", JSON.stringify(scroll), JSON.stringify(m8), JSON.stringify(f));
			expect(scroll, "the page is scrolled").not.toEqual([0, 0]);
			sameSize("800% scrolled", m8, base);
			expect(f.seated, "pair on the page").toBe(true);
			expect(f.sameBox, `pair ${f.pair} vs pen ${f.pen}`).toBe(true);
		} finally {
			await p.close();
		}
	});

	it("a selection held, zoom 200% then 800%, then syncs with nothing changed: the box is drawn once at the zoom and not again", async () => {
		const p = await open(TOP_LEFT);
		try {
			await selected(p);
			expect(await p.evaluate(() => window.pdfLassoBox.zoom(2)), "quiet after the zoom to 200%").toBe(true);
			await p.evaluate(() => window.pdfLassoBox.resetDraws());
			expect(await p.evaluate(() => window.pdfLassoBox.zoom(8)), "quiet after the zoom to 800%").toBe(true);
			expect((await st(p)).lassoDraws, "drawn again at the zoom").toBe(1);
			await p.evaluate(() => window.pdfLassoBox.syncOnce());
			await p.evaluate(() => window.pdfLassoBox.syncOnce());
			expect((await st(p)).lassoDraws, "not again at a sync with nothing changed").toBe(1);
		} finally {
			await p.close();
		}
	});

	it("a pen stroke held at 200%, ended by a zoom to 800%: no wet pixel is left, and the pair is off the page or on the pen canvas's box", async () => {
		const p = await open(TOP_LEFT);
		try {
			expect(await p.evaluate(() => window.pdfLassoBox.zoom(2)), "quiet after the zoom to 200%").toBe(true);
			await p.evaluate(() => window.pdfLassoBox.stroke(1, "pen", { x: 20, y: 140 }, { x: 90, y: 140 }));
			expect((await st(p)).idle, "the stroke is down").toBe(false);
			expect(await p.evaluate(() => window.pdfLassoBox.wetPixels()), "the stroke is drawn wet").toBeGreaterThan(0);
			expect(await p.evaluate(() => window.pdfLassoBox.zoom(8)), "quiet after the zoom to 800%").toBe(true);
			const s = await st(p);
			const f = await fit(p);
			console.log("cut", JSON.stringify(s), JSON.stringify(f));
			expect(s.idle, "the zoom ended the stroke").toBe(true);
			expect(await p.evaluate(() => window.pdfLassoBox.wetPixels()), "wet pixels left").toBe(0);
			expect(!f.seated || f.sameBox, `pair ${f.pair} vs pen ${f.pen}`).toBe(true);
		} finally {
			await p.close();
		}
	});
});
