import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const MINIMAL_CSS = readFileSync(here("./fixtures/minimal-9.0.2-theme.css"), "utf8");
const TEMPLATE = JSON.parse(readFileSync(here("./fixtures/alan-ink-75d1627a.json"), "utf8")) as Record<string, unknown>;
const PAGE_ID = "75d1627a-c4d7-4a11-947d-bc26b7f83c20", PANE = { w: 1184, h: 824 }, LOW = { w: 700, h: 260 }, PULL = 96;

function ink(count: number): string {
	let a = 37;
	const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
	const strokes = [];
	for (let i = 0; i < count; i++) {
		let x = -700 + rnd() * 1600, y = 40 + rnd() * 700, heading = rnd() * Math.PI * 2;
		const pts: number[] = [];
		for (let k = 0; k < 14; k++) {
			pts.push(Math.round(x * 100) / 100, Math.round(y * 100) / 100, 0.3 + 0.2 * rnd(), k * 8);
			heading += (rnd() - 0.5) * 0.9; x += Math.cos(heading) * 6; y += Math.sin(heading) * 6;
		}
		strokes.push({ id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, tool: "pen", color: "#2f6de0", width: 2.6, createdAt: 1788552785194, pts });
	}
	return JSON.stringify({ ...TEMPLATE, strokes, images: [], textBoxes: [] });
}

const PAGE = `
import "./panBakeRepaintPage.ts";
import { inlineInk, overlayForPath } from "../../src/inline/InkOverlay";
import { setPenInk } from "../../src/inline/PenInk";
const PATH = "Untitled 1.md", frame = () => new Promise(r => requestAnimationFrame(() => r()));
const painted = () => new Promise(r => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); }));
const eyes = o => {
	const s = o.view.scrollDOM, c = o.committedCanvas;
	return {
		columns(from, to, over = 127) {
			const pane = s.getBoundingClientRect(), box = c.getBoundingClientRect(), k = c.width / box.width;
			const x0 = Math.max(0, Math.round((pane.left + from - box.left) * k)), x1 = Math.min(c.width, Math.round((pane.left + to - box.left) * k));
			const y0 = Math.max(0, Math.round((pane.top - box.top) * k)), y1 = Math.min(c.height, Math.round((pane.bottom - box.top) * k));
			if (x1 <= x0 || y1 <= y0) return 0;
			const d = o.committedCtx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
			let n = 0;
			for (let i = 3; i < d.length; i += 4) if (d[i] > over) n++;
			return n;
		},
		bare() { const pane = s.getBoundingClientRect(), box = c.getBoundingClientRect(); return Math.max(0, box.left - pane.left) + Math.max(0, pane.right - box.right); },
	};
};
window.leftInk = {
	async comesIn(px, near, places) {
		const o = overlayForPath(PATH), s = o.view.scrollDOM, { columns } = eyes(o), frames = [];
		let sizes = 0, asked = 0, came = false;
		setPenInk(false); s.scrollTop = 0; s.scrollLeft = 0;
		for (let i = 0; i < 8; i++) await frame();
		const pane = s.getBoundingClientRect(), rest = o.columnLeft() + o.viewportPan.x, top = o.documentTopUnpanned() + o.panY(), k = o.scale;
		const gone = inlineInk.strokes(PATH).filter(t => rest + t.bbox.x * k < pane.left - near);
		inlineInk.applyRemove(PATH, gone.map(t => t.id)); o.damage.addAll(); o.scheduleRepaint("other");
		for (let i = 0; i < 12; i++) await frame();
		const past = pane.left - Math.min(...inlineInk.strokes(PATH).map(t => rest + t.bbox.x * k));
		o.viewportPan.x = px; o.viewportPan.y = 0; o.writeViewportPan(); o.scheduleRepaint("scroll");
		for (let i = 0; i < 6; i++) await frame();
		const sync = o.syncBand;
		o.syncBand = function (...a) { const out = sync.apply(this, a); if (this.bounceState) { asked++; if (out === "resized") sizes++; } return out; };
		const started = !!o.resumeStrandedPan(), margin = -o.band.left * o.cssScale;
		o.scheduleRepaint("scroll");
		for (let i = 0; i < 200; i++) {
			await painted();
			if (!o.bounceState) break;
			const slide = o.bounceOffset.x;
			if (came) { const due = places.filter(d => slide - d > 3); frames.push({ slide, due: due.length, missing: due.filter(d => columns(slide - d - 2, slide - d + 2, 60) < 20) }); }
			else if (asked) {
				const like = inlineInk.strokes(PATH)[0];
				const news = places.map((d, n) => {
					const x = (pane.left - d - rest) / k, y = (pane.top + 40 - top) / k, step = 12 / k;
					return { ...like, id: "00000000-0000-4000-8000-99999999999" + n, points: like.points.map((p, j) => ({ ...p, x, y: y + j * step })), bbox: { x: x - 4, y: y - 4, width: 8, height: like.points.length * step + 8 } };
				});
				came = o.applyInkOp({ type: "add", path: PATH, strokes: news });
			}
		}
		return { canvas: !!o.canvasMode, started, came, past, margin, frames, sizes };
	},
	async pullAndLetGo(px) {
		const o = overlayForPath(PATH), s = o.view.scrollDOM, sizes = [], frames = [], { columns, bare } = eyes(o);
		setPenInk(false); s.scrollTop = 0; s.scrollLeft = 0;
		for (let i = 0; i < 8; i++) await frame();
		const before = columns(0, s.clientWidth);
		o.viewportPan.x = px; o.viewportPan.y = 0; o.writeViewportPan(); o.scheduleRepaint("scroll");
		for (let i = 0; i < 6; i++) await frame();
		const held = []; for (let i = 0; i <= px; i++) held.push(columns(px - i, px));
		const sync = o.syncBand;
		o.syncBand = function (...a) { const out = sync.apply(this, a); if (out === "resized") sizes.push({ left: this.band.left, width: this.band.width, slide: this.bounceState ? this.bounceOffset.x : 0 }); return out; };
		const started = !!o.resumeStrandedPan();
		for (let i = 0; i < 200; i++) {
			await frame();
			if (i === 0 || i === 3) o.scheduleRepaint("scroll");
			await Promise.resolve();
			const slide = o.bounceState ? o.bounceOffset.x : 0;
			if (o.bounceState) frames.push({ slide, shown: columns(0, slide), held: held[Math.round(slide)], bare: bare() });
			else if (frames.length) break;
		}
		for (let i = 0; i < 20; i++) await frame();
		o.scheduleRepaint("scroll");
		for (let i = 0; i < 6; i++) await frame();
		return { canvas: !!o.canvasMode, started, before, whole: held[px], frames, sizes, after: columns(0, s.clientWidth), bareAfter: bare(), margin: -o.band.left };
	},
};
`;

type Run = { canvas: boolean; started: boolean; before: number; whole: number; frames: { slide: number; shown: number; held: number; bare: number }[]; sizes: object[]; after: number; bareAfter: number; margin: number };
type Late = { canvas: boolean; started: boolean; came: boolean; past: number; margin: number; frames: { slide: number; due: number; missing: number[] }[]; sizes: number };
let browser: Browser, script = "";
beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: here("."), loader: "js" }, bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: here("./iphoneObsidianStub.ts") } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, args: ["--force-device-scale-factor=2", "--window-size=1700,1000"] });
}, 180_000);
afterAll(async () => { await browser?.close(); });

async function run<T>(zoom: number, pane: { w: number; h: number }, call: string, ...args: unknown[]): Promise<T> {
	const context = await browser.newContext({ viewport: null }), page = await context.newPage();
	try {
		await page.setContent(`<!doctype html><body class="theme-dark" style="margin:0; --font-text-size:19px; --background-modifier-border:#777777"></body>`);
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addStyleTag({ content: MINIMAL_CSS });
		await page.addScriptTag({ content: script });
		await page.evaluate(([z, s, id, w, h, n]) => (window as any).panBake.mount(z, s, id, w, h, n), [zoom, ink(240), PAGE_ID, pane.w, pane.h, 240] as const);
		await page.evaluate(() => (window as any).panBake.awaitWhole());
		return await page.evaluate(([name, a]) => (window as any).leftInk[name](...a), [call, args] as const) as T;
	} finally { await context.close(); }
}

describe("Infinite canvas on: ink left of the page's edge while a pulled page slides back", () => {
	for (const zoom of [0.25, 0.34, 1]) it(`at ${Math.round(zoom * 100)} percent it slides out of the pane painted, in the layer that was there`, async () => {
		const r = await run<Run>(zoom, PANE, "pullAndLetGo", PULL), wide = r.frames.filter(f => f.slide > 8);
		expect(r.canvas && r.started, "PREMISE: Infinite canvas on, and the let-go starts a slide").toBe(true);
		expect(r.whole, "PREMISE: the pull brought ink into the pane").toBeGreaterThan(400);
		expect(wide.length, "PREMISE: the slide was seen in several frames").toBeGreaterThan(4);
		expect(r.frames.filter(f => f.bare > 0), "frames with a part of the pane under no layer").toEqual([]);
		expect(wide.filter(f => f.shown < f.held * 0.95 - 40), "frames that show less ink left of the edge than the held pull did there").toEqual([]);
		expect(r.bareAfter, "behind the slide, px of the pane under no layer").toBe(0);
		expect(Math.abs(r.after - r.before), "behind the slide, ink in the pane against before the pull").toBeLessThanOrEqual(r.before * 0.01);
		expect(r.sizes, "new sizes of the layer from the let-go to behind the slide").toEqual([]);
	}, 120_000);

	const places = [66, 72, 78, 84];
	for (const zoom of [0.25, 0.34, 0.5]) it(`at ${Math.round(zoom * 100)} percent in a pane ${LOW.h} px high, ink that comes in ${places[0]} to ${places[3]} px past the edge while the page slides stands painted from its first frame`, async () => {
		let r = await run<Late>(zoom, LOW, "comesIn", PULL, 40, places);
		for (let i = 0; i < 3 && !r.frames.some(f => f.due > 0); i++) r = await run<Late>(zoom, LOW, "comesIn", PULL, 40, places);
		expect(r.canvas && r.started && r.came, "PREMISE: Infinite canvas on, a slide, and the ink came in").toBe(true);
		expect(r.past, "PREMISE: ink past the edge at the let-go").toBeGreaterThan(0);
		expect(r.margin, "PREMISE: the layer's margin holds that ink and not the new").toBeGreaterThan(r.past);
		expect(r.margin, "PREMISE: the layer's margin holds that ink and not the new").toBeLessThan(places[0]!);
		expect(r.frames.some(f => f.due > 0), "PREMISE: a frame of the slide shows a place of the new ink").toBe(true);
		expect(r.frames.filter(f => f.missing.length > 0), "frames in which new ink the pane shows is not painted").toEqual([]);
		expect(r.sizes, "new sizes of the layer in the slide").toBeLessThanOrEqual(1);
	}, 120_000);
});
