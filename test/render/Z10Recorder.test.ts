import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

declare const process: { env: Record<string, string | undefined> };
const OUT = process.env.HW_Z10_OUT;
let browser: Browser, script: string;

beforeAll(async () => {
	if (!OUT) return;
	mkdirSync(OUT, { recursive: true });
	const b = await build({
		entryPoints: [fileURLToPath(new URL("./scrollColumnAnchorPage.ts", import.meta.url))],
		bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) },
	});
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);

const realBrowsers = new Map<number, Browser>();
async function browserFor(realDsf?: number): Promise<Browser> {
	if (realDsf === undefined) return browser;
	let b = realBrowsers.get(realDsf);
	if (!b) { b = await chromium.launch({ headless: true, args: [`--force-device-scale-factor=${realDsf}`, "--window-size=1500,900"] }); realBrowsers.set(realDsf, b); }
	return b;
}

afterAll(async () => { await browser?.close(); for (const b of realBrowsers.values()) await b.close(); });

type Cell = { name: string; zoom: number; infiniteCanvas: boolean; farVisual?: number; transformHost?: boolean; dsf?: number; realDsf?: number; plantLimit?: number; external?: number; resizeBy?: number };

async function record(cell: Cell): Promise<any> {
	const page = cell.realDsf !== undefined
		? await (await (await browserFor(cell.realDsf)).newContext({ viewport: null })).newPage()
		: await browser.newPage({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: cell.dsf ?? 2 });
	try {
		const errors: string[] = [];
		page.on("pageerror", e => errors.push(e.message));
		await page.setContent('<!doctype html><body style="margin:0"></body>');
		await page.addStyleTag({
			content: css + readFileSync(fileURLToPath(new URL("./noteViewportCamera.css", import.meta.url)), "utf8") + REAL_OBSIDIAN_CSS,
		});
		await page.addScriptTag({ content: script });
		const far = cell.farVisual !== undefined;
		const options = { axis: "both", infiniteCanvas: cell.infiniteCanvas, routed: true, far: true, rapid: true, frames: 30, distance: 39, pixels: true,
			...(far ? { farVisual: cell.farVisual, host: false, fitCommit: false } : {}), z10: true, z10TransformHost: !!cell.transformHost, z10PlantLimit: cell.plantLimit, z10External: cell.external, z10ResizeBy: cell.resizeBy };
		const t0 = Date.now();
		const r = await page.evaluate(
			a => (window as any).scrollColumnAnchor.run(true, "lagFlingDense", a.zoom, false, false, 0, .25, a.options),
			{ zoom: cell.zoom, options }
		);
		const summary = {
			cell, wallMs: Date.now() - t0, errors, farReached: r.farReached,
			rounds: r.rounds.map((x: any) => ({ round: x.round, full: x.scroll.full, bandMoved: x.scroll.bandMoved,
				cameraOnly: x.scroll.cameraChangesWithoutBand.length, maxFrameDeltaVisual: x.scroll.camera.maxFrameDeltaVisual,
				changes: x.scroll.cameraChangesWithoutBand, drawCameraOnly: x.draw.cameraChangesWithoutBand.length })),
			z10Rows: r.z10?.rows.length ?? 0, z10Anchor: r.z10?.rows.reduce((n: number, row: any) => n + row.anchor.length, 0) ?? 0,
			refusals: r.z10?.refusalLog ?? null, installedAt: r.z10?.installedAt ?? null,
		};
		writeFileSync(`${OUT}/${cell.name}.json`, JSON.stringify({ summary, z10: r.z10, rounds: r.rounds.map((x: any) => ({ round: x.round, scroll: x.scroll })) }));
		// eslint-disable-next-line no-console
		console.log(`Z10 ${cell.name} rows=${summary.z10Rows} anchorCalls=${summary.z10Anchor} refusals=${JSON.stringify(summary.refusals)} ` +
			`rounds=${JSON.stringify(summary.rounds.map((x: any) => [x.full, x.bandMoved, x.cameraOnly]))} wallMs=${summary.wallMs}`);
		return { r, summary };
	} finally {
		await page.close();
	}
}

const CELLS: Cell[] = [
	{ name: "far-0.1-11482-ic", zoom: .1, infiniteCanvas: true, farVisual: 11482 },
	{ name: "far-0.1-22964-ic", zoom: .1, infiniteCanvas: true, farVisual: 22964 },
	{ name: "frac-0.15-both-ic", zoom: .15, infiniteCanvas: true },
	{ name: "sweep-0.1-12080-ic", zoom: .1, infiniteCanvas: true, farVisual: 12080 },
	{ name: "sweep-0.1-12290-ic", zoom: .1, infiniteCanvas: true, farVisual: 12290 },
	{ name: "base-transform-0.1-11482-ic", zoom: .1, infiniteCanvas: true, farVisual: 11482, transformHost: true },
	{ name: "unit-1-both-ic", zoom: 1, infiniteCanvas: true },
	{ name: "guard-limit-2e13-far-0.1-11482-ic", zoom: .1, infiniteCanvas: true, farVisual: 11482, plantLimit: 2 ** 13 },
	{ name: "guard-external-0.9-frac-0.1-both-ic", zoom: .1, infiniteCanvas: true, external: .9 },
	{ name: "guard-realdsf1.25-far-0.1-11482-ic", zoom: .1, infiniteCanvas: true, farVisual: 11482, realDsf: 1.25 },
	{ name: "guard-realdsf1.25-frac-0.15-both-ic", zoom: .15, infiniteCanvas: true, realDsf: 1.25 },
	{ name: "realdsf2-far-0.1-11482-ic", zoom: .1, infiniteCanvas: true, farVisual: 11482, realDsf: 2 },
	{ name: "realdsf2-frac-0.15-both-ic", zoom: .15, infiniteCanvas: true, realDsf: 2 },
	{ name: "realdsf1-far-0.1-11482-ic", zoom: .1, infiniteCanvas: true, farVisual: 11482, realDsf: 1 },
	{ name: "resize-40-far-0.1-11482-ic", zoom: .1, infiniteCanvas: true, farVisual: 11482, resizeBy: 40 },
];

it.skipIf(!OUT).each(CELLS)("z10 recorder: $name", async cell => {
	const { r, summary } = await record(cell);
	expect(summary.errors, "page errors").toEqual([]);
	expect(summary.z10Rows, "syncs recorded").toBeGreaterThan(10);
	expect(summary.z10Anchor, "anchorCameraY calls recorded").toBeGreaterThan(0);
	if (cell.resizeBy) expect((r.z10?.measureCalls ?? []).filter((c: any) => c.box).length, "resize took measureNaturalColumn with a box").toBeGreaterThan(0);
	if (cell.farVisual !== undefined && cell.external === undefined) {
		expect(Math.abs(r.farReached.visualTop - cell.farVisual), "scrollTop reached the extent").toBeLessThan(2);
	}
}, 300_000);
