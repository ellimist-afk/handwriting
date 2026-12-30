import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { penPress, penMove, penRelease, linePoints } from "./cdpPen";

declare const process: { env: Record<string, string | undefined> };
const root = fileURLToPath(new URL("../../", import.meta.url));
let overlayBundle: string;
let ownedColumnRule = "";
const browsers = new Map<number, Browser>();
async function pageAt(dsf: number): Promise<Page> {
	let b = browsers.get(dsf);
	if (!b) {
		b = await chromium.launch({ headless: true, args: [`--force-device-scale-factor=${dsf}`, "--window-size=1700,1300"] });
		browsers.set(dsf, b);
	}
	const ctx = await b.newContext({ viewport: null });
	return ctx.newPage();
}

beforeAll(async () => {
	const css = readFileSync(root + "styles.css", "utf8").replace(/\r\n/g, "\n");
	const head = ".cm-editor.handwriting-note-viewport:not(.handwriting-note-viewport-own-lines) > .cm-scroller > .cm-content,\n";
	const at = css.indexOf(head);
	if (at < 0 || css.indexOf(head, at + 1) >= 0) throw new Error("styles.css: the owned column rule must match exactly once");
	ownedColumnRule = css.slice(at, css.indexOf("}", at) + 1);
	if (!ownedColumnRule.includes("min-width: var(--handwriting-note-column-width);") || !ownedColumnRule.includes("max-width: var(--handwriting-note-column-width);")) throw new Error("styles.css: the owned column rule no longer pins the width");
	overlayBundle = (await build({
		entryPoints: [root + "test/render/gridFallbackPage.ts"], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
		nodePaths: process.env.HW_TAIL_TEST_NODE_MODULES ? [process.env.HW_TAIL_TEST_NODE_MODULES] : undefined,
		alias: { obsidian: root + "test/render/androidObsidianStub.ts" },
	})).outputFiles[0]!.text;
}, 180_000);
afterAll(async () => { for (const b of browsers.values()) await b.close(); });

const ODD_DPR = 1.8257418870925903;
const pane = { w: 1322, h: 911 };
const ARMS: ReadonlyArray<{ dsf: number; zoom: number; tile: "on" | "off" }> = [
	{ dsf: 2, zoom: 1, tile: "on" },
	{ dsf: 2, zoom: 1.5, tile: "on" },
	{ dsf: 2, zoom: 1.79, tile: "off" },
	{ dsf: 2, zoom: 1.95, tile: "on" },
	{ dsf: 2, zoom: 2, tile: "on" },
	{ dsf: 2, zoom: 2.5, tile: "on" },
	{ dsf: 2, zoom: 3.5, tile: "on" },
	{ dsf: 2, zoom: 4, tile: "on" },
	{ dsf: 2, zoom: 6, tile: "on" },
	{ dsf: 2, zoom: 8, tile: "on" },
	{ dsf: ODD_DPR, zoom: 1, tile: "on" },
	{ dsf: ODD_DPR, zoom: 1.5, tile: "off" },
	{ dsf: ODD_DPR, zoom: 1.79, tile: "off" },
	{ dsf: ODD_DPR, zoom: 1.95, tile: "off" },
	{ dsf: ODD_DPR, zoom: 2, tile: "off" },
	{ dsf: ODD_DPR, zoom: 2.5, tile: "off" },
	{ dsf: ODD_DPR, zoom: 3.5, tile: "off" },
	{ dsf: ODD_DPR, zoom: 4, tile: "off" },
	{ dsf: ODD_DPR, zoom: 6, tile: "off" },
	{ dsf: ODD_DPR, zoom: 8, tile: "off" },
];

type Layers = {
	dpr: number; cssScale: number; pinchScaleNow: number; backing: number; hostZoom: boolean;
	tile: { w: number; h: number; grid: number | null; on: boolean };
	tail: { w: number; h: number; grid: number | null; mode: string; tileW: number };
	band: { w: number; h: number };
};
type Meter = { events: number; fullDraws: number; perEvent: number };

async function arm(dsf: number, zoom: number) {
	const page = await pageAt(dsf);
	try {
		await page.addScriptTag({ content: overlayBundle });
		await page.addStyleTag({ content: ownedColumnRule });
		const read = await page.evaluate(([p, k]) => (window as any).scrollColumnAnchor.runTearMount(k, 0, p, true, { fx: 0.5, fy: 0.5 }), [pane, zoom] as const);
		const column = await page.evaluate(() => {
			const host = document.querySelector(".cm-editor") as HTMLElement, content = document.querySelector(".cm-content") as HTMLElement;
			return { want: host.style.getPropertyValue("--handwriting-note-column-width").trim(), minWidth: getComputedStyle(content).minWidth };
		});
		if (column.want ? column.minWidth !== column.want : zoom > 1) throw new Error(`the owned column rule did not resolve at ${zoom}: ${JSON.stringify(column)}`);
		const layers = await page.evaluate(() => (window as any).gridFallback.layers()) as Layers;
		const r = read.rects.pane as { l: number; t: number; w: number; h: number };
		const cdp = await page.context().newCDPSession(page);
		const y = Math.round(r.t + r.h * 0.4), x0 = Math.round(r.l + 60);
		const points = linePoints({ x: x0, y }, { x: x0 + 600, y: y + 120 }, 160);
		await page.evaluate(() => (window as any).gridFallback.meterStart());
		await penPress(cdp, points[0]!.x, points[0]!.y, { pressure: 0.6 });
		let meter: Meter;
		try {
			for (const p of points.slice(1)) await penMove(cdp, p.x, p.y, { pressure: 0.6 });
			meter = await page.evaluate(() => (window as any).gridFallback.meterRead()) as Meter;
		} finally {
			await penRelease(cdp, points.at(-1)!.x, points.at(-1)!.y);
		}
		await page.evaluate(() => (window as any).scrollColumnAnchor.runTearTeardown());
		return { layers, meter };
	} finally {
		await page.context().close();
	}
}

for (const { dsf, zoom, tile } of ARMS) it(tile === "on"
	? `ratio ${dsf}, note zoom ${zoom}: the small pen layers are on`
	: `ratio ${dsf}, note zoom ${zoom}: the wet tile is off and every pen event draws into the full wet canvas; the tail tile is on`, async () => {
	const { layers: L, meter } = await arm(dsf, zoom);
	// eslint-disable-next-line no-console
	console.log(`ZOOM LAYERS [real flag --force-device-scale-factor=${dsf}] zoom ${zoom}: layers ${JSON.stringify(L)} cost ${JSON.stringify(meter)}`);
	expect(L.dpr, "the rig does not hold the device ratio").toBe(dsf);
	expect(L.pinchScaleNow, "the note did not reach the zoom").toBeCloseTo(zoom, 12);
	if (tile === "on") {
		expect(L.tile.w > 1 && L.tile.h > 1, `the wet tile is off at ${zoom}: every pen event draws into the full wet canvas`).toBe(true);
	} else {
		expect({ w: L.tile.w, h: L.tile.h, grid: L.tile.grid }, `the wet tile is on at ${zoom}: this arm holds it off (a 1 x 1 bitmap, no grid)`).toEqual({ w: 1, h: 1, grid: null });
	}
	expect(L.tail.tileW, "the tail has no compact tile").toBeGreaterThan(0);
	expect(meter.events, "the meter saw no pen event: the draw count below proves nothing").toBeGreaterThan(0);
	if (tile === "on") {
		expect(meter.fullDraws, `a 160-move stroke drew ${meter.fullDraws} times into the full wet canvas`).toBeLessThanOrEqual(10);
	} else {
		expect(meter.fullDraws, `a 160-move stroke drew ${meter.fullDraws} times into the full wet canvas: this arm holds 160, one per pen event`).toBe(160);
	}
	expect(L.backing, `the backing is ${L.backing} at ratio ${dsf}, zoom ${zoom}: not ratio x zoom, so the ink is a smaller raster stretched to the zoom`).toBeCloseTo(dsf * zoom, 9);
}, 120_000);
