import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

declare const process: { env: Record<string, string | undefined> };
let browser: Browser, script: string;
const report: unknown[] = [];
const STABILIZER_CAP = 1 / 1024;
const RAW_DELTA_MARGIN = STABILIZER_CAP / 4;
const farRawDeltas: { arm: string; maxFrame: number; maxPrior: number }[] = [];
const verbose = () => !!(process.env.HW_LAG_REPORT || process.env.HW_LAG_VERBOSE);
const ulp32 = (x: number): number => Math.pow(2, Math.floor(Math.log2(Math.abs(x) || 1)) - 23);
const zoomLoopIt = process.env.HW_LAG_FAR === "1" ? it : it.skip;
const note = (line: string): void => { if (verbose()) console.log(line); };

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
	if (process.env.HW_LAG_REPORT) writeFileSync(process.env.HW_LAG_REPORT, JSON.stringify(report, null, 1));
});

async function arm(plant: "lag" | "lagNoIc" | "lagDense" | "lagFling" | "lagFlingDense" | "lagCreep" | "bandCost", pinch = 0.1, options?: { axis: "x" | "y" | "both"; routed: boolean; far: boolean; rapid: boolean; infiniteCanvas: boolean; frames: number; distance: number; pixels?: boolean; farVisual?: number; host?: boolean; zoomCycles?: number; fitCommit?: boolean; fitThenPinch?: number[] }, readable = true) {
	const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: 2 });
	try {
		const errors: string[] = [];
		page.on("pageerror", e => errors.push(e.message));
		await page.setContent('<!doctype html><body style="margin:0"></body>');
		if (options?.host && process.env.HW_DRAW_HOST_CSS) await page.addStyleTag({ content: readFileSync(process.env.HW_DRAW_HOST_CSS, "utf8") });
		await page.addStyleTag({
			content:
				css +
				readFileSync(fileURLToPath(new URL("./noteViewportCamera.css", import.meta.url)), "utf8") +
				REAL_OBSIDIAN_CSS,
		});
		await page.addScriptTag({ content: script });
		const tracing = !!(options?.zoomCycles && process.env.HW_LAG_TRACE);
		if (tracing) await browser.startTracing(page, { path: `${process.env.HW_LAG_TRACE}-${pinch}-${options!.farVisual}.json`, categories: process.env.HW_LAG_TRACE_CATS?.split(",") ?? ["devtools.timeline", "disabled-by-default-devtools.timeline", "blink.user_timing"] });
		const r = await page.evaluate(
			a => (window as any).scrollColumnAnchor.run(a.readable, a.plant, a.pinch, false, false, 0, .25, a.options),
			{ plant, pinch, options, readable }
		);
		if (tracing) await browser.stopTracing();
		expect(errors, `page errors in ${plant}: ${errors.join(" | ")}`).toEqual([]);
		report.push(r);
		return r;
	} finally {
		await page.close();
	}
}

function checkArmPatches(name: string, r: any): void {
	// eslint-disable-next-line no-console
	console.log(`LAG ${name} step=${r.step} points=${r.points} (${r.injected}x${r.pointsPer}) flingEvents=${r.flingEvents} selfTest=${JSON.stringify(r.selfTest)}`);
	expect(r.selfTest, `${name} self-test`).toEqual({ repaintSeen: true, resizeSeen: true, extentSeen: true, scheduleSeen: true, bandSeen: true });
	expect(r.strokes, `${name} strokes injected`).toBeGreaterThanOrEqual(r.injected);
}

function checkArm(name: string, r: any): void {
	// eslint-disable-next-line no-console
	console.log(`LAG ${name} step=${r.step} points=${r.points} (${r.injected}x${r.pointsPer}) flingEvents=${r.flingEvents} selfTest=${JSON.stringify(r.selfTest)}`);
	for (const round of r.rounds) {
		// eslint-disable-next-line no-console
		console.log(`LAG ${name} ` + JSON.stringify(round));
	}
	expect(r.selfTest, `${name} self-test`).toEqual({ repaintSeen: true, resizeSeen: true, extentSeen: true, scheduleSeen: true, bandSeen: true });
	const lefts = r.rounds.map((x: any) => x.scrollLeft);
	expect(lefts[0], `${name} round 0 did not move: ${lefts.join()}`).toBeGreaterThan(0);
	expect(lefts[1], `${name} round 1 did not move: ${lefts.join()}`).toBeGreaterThan(lefts[0]);
	expect(lefts[2], `${name} round 2 did not move: ${lefts.join()}`).toBeGreaterThan(lefts[1]);
	expect(r.strokes, `${name} strokes injected`).toBeGreaterThanOrEqual(r.injected);
}

it("the scroll-then-draw sequence at 10% zoom is measured, not assumed", async () => {
	const on = await arm("lag");
	checkArm("IC-on", on);
	expect(on.rounds.map((x: any) => x.scrollLeft).some((n: number) => n > 0)).toBe(true);
});

it("density and fling are measured on the same sequence", async () => {
	const dense = await arm("lagDense");
	const flung = await arm("lagFling");
	const both = await arm("lagFlingDense");
	checkArm("dense", dense);
	checkArm("fling", flung);
	checkArm("fling-dense", both);
	for (const r of [flung, both]) {
		expect(r.flingEvents, "fling events").toBe(30);
		for (const round of r.rounds) {
			expect(round.scroll.gaps.length, "frames driven in the fling").toBe(30);
		}
	}
	for (const r of [dense, both]) expect(r.pointsPer).toBe(200);
	for (const r of [flung, both]) {
		for (const round of r.rounds) {
			expect(round.scroll.bandMoved, `band re-pins in a fling: ${JSON.stringify(round.scroll.bandMoved)}`).toBeLessThan(15);
			expect(round.scroll.bandStill, "frames the band sat still through").toBeGreaterThan(15);
			expect(round.scroll.full, "whole-world repaints").toBe(round.scroll.bandMoved);
		}
	}
});

it("a scroll that does not move the band does not re-rasterise the world", async () => {
	const creep = await arm("lagCreep");
	checkArmPatches("creep", creep);
	for (const round of creep.rounds) {
		// eslint-disable-next-line no-console
		console.log("LAG creep " + JSON.stringify(round));
	}
	for (const round of creep.rounds) {
		expect(round.scroll.gaps.length, "frames driven").toBe(30);
		expect(round.scroll.bandStill + round.scroll.bandMoved + round.scroll.bandResized, "band consulted").toBeGreaterThan(0);
	}
	expect(creep.rounds[2].scrollLeft, "creep moved the scroller").toBeGreaterThan(creep.rounds[0].scrollLeft);
});

it.each([
	{ zoom: .1, axis: "both" as const, infiniteCanvas: true },
	{ zoom: .15, axis: "both" as const, infiniteCanvas: true },
	{ zoom: .1, axis: "x" as const, infiniteCanvas: true },
	{ zoom: 1, axis: "both" as const, infiniteCanvas: true },
])("fractional scroll/draw steps keep a stationary band cheap: $zoom/$axis/IC=$infiniteCanvas", async ({ zoom, axis, infiniteCanvas }) => {
	const r = await arm("lagFlingDense", zoom, { axis, infiniteCanvas, routed: true, far: true, rapid: true, frames: 30, distance: 39, pixels: true });
	checkArmPatches("fractional", r);
	expect(r.quality.originalUnchanged).toBe(true);
	expect(r.quality.roundtrip).toBe(true);
	expect(r.quality.savedCount).toBe(r.strokes);
	expect(r.reflow[1].origin - r.reflow[0].origin, "the content really moved by a fractional layout offset").toBeCloseTo(1.25, 2);
	expect(r.reflow[2].origin).toBeCloseTo(r.reflow[0].origin, 2);
	for (const sample of r.reflow) expect(sample.error, "ink follows real Y layout changes").toBeLessThan(.002);
	for (const round of r.rounds) {
		expect(round.added, "a routed stroke committed in every round").toBe(1);
		expect(round.acceptedPoints, "the routed down and both distinct moves reached stored ink").toEqual([3]);
		expect(round.wetPixels + round.tailPixels, "new ink reaches the live ribbon/head at the routed endpoint").toBeGreaterThan(0);
		expect(round.committedPixels, "new ink reaches the committed canvas at the same endpoint").toBeGreaterThan(0);
		expect(round.freshPure, "diagnostic reads do not advance the canonical origin").toBe(true);
		expect(round.freshError).toBeLessThan(.002);
		const first = round.scroll.input[0].before, last = round.scroll.input.at(-1).after;
		expect((last[0] - first[0]) * zoom, "the finger reached the tested X range").toBeGreaterThan(25);
		if (axis === "both") expect((last[1] - first[1]) * zoom, "the finger reached the tested Y range").toBeGreaterThan(25);
		expect.soft(round.scroll.cameraChangesWithoutBand, "scrolling alone must not manufacture Y camera motion").toEqual([]);
		expect.soft(round.scroll.full, "full redraws follow actual band moves").toBe(round.scroll.bandMoved);
		expect.soft(round.scroll.camera.maxFrameDeltaVisual, "raw origin delta per frame near the top").toBeLessThanOrEqual(RAW_DELTA_MARGIN);
		expect.soft(round.draw.cameraChangesWithoutBand.length, `a stroke after a scroll must not move the camera on its own at ${zoom}`).toBe(0);
	}
});

it("a pinch to 0.019 settles at the ten-percent floor, and Fit's commit at 0.019 costs what the band at 1.0 costs", async () => {
	const pinched = await arm("bandCost", 0.019);
	expect(pinched.cssScale, `0.019 was pinched to; the manual floor is what settled`).toBe(0.1);
	const fit = await arm("bandCost", 0.019, { fitCommit: true } as any);
	const one = await arm("bandCost", 1);
	for (const [name, r] of [["fit-0.019", fit], ["one-1.0", one]] as const) {
		// eslint-disable-next-line no-console
		console.log(`BAND ${name} cssScale=${r.cssScale} client=${r.clientWidth}x${r.clientHeight} margin=${r.margin} (visual ${r.marginVisual}) band=${JSON.stringify(r.band)} bandVisual=${JSON.stringify(r.bandVisual)} canvases=${r.canvasCount} max=${r.maxCanvasPx} px=${r.backingPx} bytes=${r.backingBytes} cap/canvas=${r.capPerCanvas}`);
	}
	const fitOffsetWidth = (fit as { containerOffsetWidth?: number | null }).containerOffsetWidth ?? 0;
	expect(fitOffsetWidth, "the Fit read carries the container's offset width").toBeGreaterThan(0);
	expect(Math.abs(fit.cssScale - 0.019), `Fit committed 0.019 within the measurement's own bound, 2 x 0.019 / ${fitOffsetWidth}`).toBeLessThanOrEqual(2 * 0.019 / fitOffsetWidth);
	expect(fit.cssScale, "Fit settled under the manual floor").toBeLessThan(0.1);
	expect(one.cssScale).toBe(1);
	expect(fit.hScrollable, "hMargin state must match between the two arms").toBe(one.hScrollable);
	expect(fit.margin, "the fraction binds, not the lifted ceiling").toBeLessThan(320 / fit.cssScale);
	expect(fit.bandVisual!.height).toBeCloseTo(one.bandVisual!.height, 0);
	expect(Math.abs((fit.bandVisual!.width - one.bandVisual!.width) - 2 * (fit.marginVisual as number)),
		`the zoomed-out band is wider by its two horizontal margins, px (band delta ${(fit.bandVisual!.width - one.bandVisual!.width).toFixed(2)}, margins ${(2 * (fit.marginVisual as number)).toFixed(2)})`)
		.toBeLessThanOrEqual(1);
	const bandPx = (r: unknown) => (r as { bandLayersBackingPx: number }).bandLayersBackingPx;
	expect(bandPx(fit) / bandPx(one), "the backing grows exactly as the band does, zoomed out : 1.0")
		.toBeCloseTo(fit.bandVisual!.width / one.bandVisual!.width, 2);
	type TailRead = { w: number; h: number; grid: number | null; tileW: number; tileH: number; backing: number; fullW: number; fullH: number };
	for (const [name, r] of [["fit", fit], ["1.0", one]] as const) {
		const t = (r as unknown as { tailBacking: TailRead | null }).tailBacking;
		expect(t, `${name}: the tail's own backing is read`).toBeTruthy();
		if (t!.grid) {
			const side = Math.ceil(256 * t!.backing / t!.grid) * t!.grid;
			const tile = { w: Math.min(side, Math.floor(t!.fullW / t!.grid) * t!.grid), h: Math.min(side, Math.floor(t!.fullH / t!.grid) * t!.grid) };
			expect({ w: t!.w, h: t!.h }, `${name}: the idle tail is the 256 css px tile on the joint grid`).toEqual(tile);
		} else {
			expect({ w: t!.w, h: t!.h }, `${name}: no joint grid, the idle tail keeps the full band`).toEqual({ w: t!.fullW, h: t!.fullH });
		}
	}
	expect(fit.maxCanvasPx).toBeLessThanOrEqual(fit.capPerCanvas);
});

it("after Fit to 5%, a pinch in to 7% settles, a pinch out to 6% leaves 7%, and from 12% a pinch out stops at 10%", async () => {
	const r = await arm("bandCost", 0.05, { fitCommit: true, fitThenPinch: [0.07, 0.06, 0.12, 0.05], plantEaseLoop: !!process.env.HW_PLANT_BAND_LOOP } as any);
	const steps = (r as { fitPinchSteps: { from: number; target: number; pinchScaleNow: number; cssScale: number; offsetWidth: number | null; bounceSyncs: number; bounceResized: number; bounceMoved: number; sameInputSyncs: number; syncs: unknown[] }[] }).fitPinchSteps;
	note(`FITFLOOR steps=${JSON.stringify(steps)}`);
	expect(steps.map(s => s.target)).toEqual([0.07, 0.06, 0.12, 0.05]);
	const settled = [0.07, 0.07, 0.12, 0.1];
	steps.forEach((s, i) => {
		expect(s.pinchScaleNow, `step ${i} ${s.from} -> ${s.target} committed`).toBeCloseTo(settled[i]!, 9);
		expect(Math.abs(s.cssScale - settled[i]!), `step ${i} ${s.from} -> ${s.target} settled cssScale ${s.cssScale}`).toBeLessThanOrEqual(2 * settled[i]! / (s.offsetWidth ?? 1));
		expect(s.sameInputSyncs, `step ${i} ${s.from} -> ${s.target}: band synced from unchanged inputs while the ease plays (${JSON.stringify(s.syncs)})`).toBe(0);
	});
	expect(steps[0]!.bounceResized, `step 0 ${steps[0]!.from} -> ${steps[0]!.target}: band resizes while the ease plays (${JSON.stringify(steps.map(s => [s.bounceResized, s.bounceMoved]))})`).toBeGreaterThanOrEqual(1);
});

const FAR_ALAN = 11482;
const farHost = () => !!process.env.HW_DRAW_HOST_CSS;
function logFar(name: string, r: any): void {
	note(`LAGFAR ${name} stabilizer=${r.stabilizerPresent} host=${farHost()} hostProof=${JSON.stringify(r.hostProof)} reached=${JSON.stringify(r.farReached)} reflow=${JSON.stringify(r.reflow)}`);
	for (const round of r.rounds) {
		const c = round.scroll.camera;
		note(`LAGFAR ${name} round=${round.round} cameraOnly=${round.scroll.cameraChangesWithoutBand.length} full=${round.scroll.full} bandMoved=${round.scroll.bandMoved} ` +
			`syncs=${c.syncs} pairs=${c.pairs} maxPrior=${c.maxPriorDeltaVisual} overCapPrior=${c.overCapPrior}/${c.withPrior} maxFrame=${c.maxFrameDeltaVisual} overCapFrame=${c.overCapFrame}/${c.pairs} ` +
			`yChanges=${c.cameraYChangesSameBasis} xChanges=${c.cameraXChangesSameBasis} maxX=${c.maxXDeltaVisual} errOverlayTop=${c.maxOverlayTopErr} errDocTop=${c.maxDocTopErr} ` +
			`errOverlayLeft=${c.maxOverlayLeftErr} errContentLeft=${c.maxContentLeftErr} ownedNull=${JSON.stringify(round.scroll.ownedColumn)} at=${JSON.stringify(c.at)} worst=${JSON.stringify(c.worst)} ` +
			`gapMax=${round.scroll.gapMax} draw.full=${round.draw.full} draw.cameraOnly=${round.draw.cameraChangesWithoutBand.length} draw.camera=${JSON.stringify({ ...round.draw.camera, worst: undefined })}`);
	}
}

it("the far extent fixture still draws, reaches and saves: 0.15/17223", async () => {
	const far = Math.round(114822 * .15);
	const r = await arm("lagFlingDense", .15, { axis: "both", infiniteCanvas: true, routed: true, far: true, farVisual: far, rapid: true, frames: 30, distance: 39, pixels: true, host: farHost() });
	checkArmPatches(`far-live-${far}`, r);
	if (farHost()) expect(r.hostProof.shell && r.hostProof.appCssVar !== "", `host CSS in force: ${JSON.stringify(r.hostProof)}`).toBe(true);
	expect(Math.abs(r.farReached.visualTop - far), `scrollTop reached ${far} visual px`).toBeLessThan(2);
	expect(Math.abs(r.farReached.visualLeft - far), `scrollLeft reached ${far} visual px`).toBeLessThan(2);
	expect(r.quality.originalUnchanged, "the ink that was there is untouched").toBe(true);
	expect(r.quality.roundtrip, "every stroke survives the save round trip").toBe(true);
	expect(r.quality.savedCount, "the store holds every live stroke").toBe(r.strokes);
	for (const round of r.rounds) {
		expect(round.added, "a routed stroke committed in every round").toBe(1);
		expect(round.committedPixels, "new ink reaches the committed canvas").toBeGreaterThan(0);
		expect(round.scroll.camera.syncs, "adopted camera syncs recorded").toBeGreaterThan(10);
		expect(round.scroll.camera.pairs, "same-basis pairs recorded").toBeGreaterThan(5);
		if (r.stabilizerPresent) expect(round.scroll.camera.withPrior, "raw compared against a retained origin").toBeGreaterThan(0);
	}
}, 180_000);

it.each([
	{ zoom: .1, far: FAR_ALAN, infiniteCanvas: true },
	{ zoom: .1, far: FAR_ALAN * 2, infiniteCanvas: true },
	{ zoom: .15, far: FAR_ALAN, infiniteCanvas: true },
	{ zoom: .15, far: Math.round(114822 * .15), infiniteCanvas: true },
	{ zoom: .15, far: FAR_ALAN * 2, infiniteCanvas: true },
	{ zoom: .15, far: FAR_ALAN * 4, infiniteCanvas: true },
])("far extent fractional scroll/draw keeps a stationary band cheap: $zoom/$far/IC=$infiniteCanvas", async ({ zoom, far, infiniteCanvas }) => {
	await farExtentArm(zoom, far, infiniteCanvas, false);
}, 180_000);

it.skipIf(!process.env.HW_FIT_SCALE_ARMS).each([
	{ zoom: .05, far: Math.round(114822 * .05), infiniteCanvas: true },
	{ zoom: .05, far: FAR_ALAN, infiniteCanvas: true },
])("fit-scale far extent fractional scroll/draw: $zoom/$far/IC=$infiniteCanvas", async ({ zoom, far, infiniteCanvas }) => {
	await farExtentArm(zoom, far, infiniteCanvas, true);
}, 600_000);

async function farExtentArm(zoom: number, far: number, infiniteCanvas: boolean, fitCommit: boolean): Promise<void> {
	const r = await arm("lagFlingDense", zoom, { axis: "both", infiniteCanvas, routed: true, far: true, farVisual: far, rapid: true, frames: 30, distance: 39, pixels: true, host: farHost(), fitCommit });
	checkArmPatches(`far-${zoom}-${far}-${infiniteCanvas}`, r);
	if (farHost()) expect(r.hostProof.shell && r.hostProof.appCssVar !== "", `host CSS in force: ${JSON.stringify(r.hostProof)}`).toBe(true);
	logFar(`${zoom}/${far}/IC=${infiniteCanvas}`, r);
	expect(Math.abs(r.farReached.visualTop - far), `scrollTop reached ${far} visual px`).toBeLessThan(2);
	expect(Math.abs(r.farReached.visualLeft - far), `scrollLeft reached ${far} visual px`).toBeLessThan(2);
	expect(r.quality.originalUnchanged).toBe(true);
	expect(r.quality.roundtrip).toBe(true);
	expect(r.quality.savedCount).toBe(r.strokes);
	const reflowBar = 2.5e-5 + 2 * ulp32(far);
	for (const sample of r.reflow) expect.soft(sample.error, `ink follows real Y layout changes (bar ${reflowBar} at ${far} visual px)`).toBeLessThanOrEqual(reflowBar);
	for (const round of r.rounds) {
		expect(round.added, "a routed stroke committed in every round").toBe(1);
		expect(round.committedPixels, "new ink reaches the committed canvas").toBeGreaterThan(0);
		const first = round.scroll.input[0].before, last = round.scroll.input.at(-1).after;
		expect((last[0] - first[0]) * zoom, "the finger reached the tested X range").toBeGreaterThan(25);
		expect((last[1] - first[1]) * zoom, "the finger reached the tested Y range").toBeGreaterThan(25);
		expect(round.scroll.camera.syncs, "adopted camera syncs recorded").toBeGreaterThan(10);
		expect(round.scroll.camera.pairs, "same-basis pairs recorded").toBeGreaterThan(5);
		if (r.stabilizerPresent) expect(round.scroll.camera.withPrior, "raw compared against a retained origin").toBeGreaterThan(0);
		expect.soft(round.scroll.cameraChangesWithoutBand.length, "scrolling alone must not manufacture camera motion at the far extent").toBe(0);
		expect.soft(round.scroll.full, "full redraws follow actual band moves").toBe(round.scroll.bandMoved);
		expect.soft(round.scroll.camera.maxFrameDeltaVisual, `raw origin delta per frame at ${zoom}/${far}`).toBeLessThanOrEqual(RAW_DELTA_MARGIN);
		expect.soft(round.draw.cameraChangesWithoutBand.length, `a stroke after a scroll must not move the camera on its own at ${zoom}/${far}`).toBe(0);
	}
	farRawDeltas.push({ arm: `${zoom}/${far}/IC=${infiniteCanvas}`,
		maxFrame: Math.max(...r.rounds.map((x: any) => x.scroll.camera.maxFrameDeltaVisual)),
		maxPrior: Math.max(...r.rounds.map((x: any) => x.scroll.camera.maxPriorDeltaVisual)),
	});
}

it("the raw origin delta does not scale with the extent", () => {
	// eslint-disable-next-line no-console
	console.log("LAGFAR deltas " + JSON.stringify(farRawDeltas));
	expect(farRawDeltas.length, "far arms recorded").toBeGreaterThanOrEqual(4);
	const all = farRawDeltas.map(d => d.maxFrame);
	expect.soft(Math.max(...all), `largest raw delta across extents: ${JSON.stringify(farRawDeltas)}`).toBeLessThanOrEqual(RAW_DELTA_MARGIN);
	const FLOOR = RAW_DELTA_MARGIN / 4;
	const byZoom = new Map<string, number[]>();
	for (const d of farRawDeltas) {
		const zoom = d.arm.split("/")[0]!;
		byZoom.set(zoom, [...(byZoom.get(zoom) ?? []), d.maxFrame]);
	}
	for (const [zoom, deltas] of byZoom) {
		if (deltas.length < 2) continue;
		const hi = Math.max(...deltas);
		if (hi <= FLOOR) continue;
		const lo = Math.min(...deltas);
		expect.soft(hi / Math.max(lo, Number.MIN_VALUE), `extent scaling at zoom ${zoom}: ${JSON.stringify(deltas)} of ${JSON.stringify(farRawDeltas)}`).toBeLessThan(2);
	}
});

it("draw, pinch, draw again: the loop keeps ink and scale", async () => {
	const r = await arm("lagFlingDense", .1, { axis: "both", infiniteCanvas: true, routed: true, far: true, farVisual: 1200, rapid: true, frames: 30, distance: 39, pixels: true, zoomCycles: 2, host: farHost() });
	checkArmPatches("zoom-liveness-1200", r);
	expect(r.zoomLoop.length, "two draw/zoom/draw/zoom cycles").toBe(4);
	let stored = r.zoomLoop[0].stored - 1;
	for (const c of r.zoomLoop) {
		expect(c.zoom.settled, `cycle ${c.cycle} pinch settled at its target`).toBeCloseTo(c.zoom.to, 2);
		expect(c.added, `cycle ${c.cycle} stroke committed`).toBe(1);
		expect(c.stored, `cycle ${c.cycle} stored count`).toBe(stored + 1);
		stored = c.stored;
		expect(c.roundtrip, `cycle ${c.cycle} saved roundtrip`).toBe(true);
	}
}, 180_000);

zoomLoopIt.each([
	{ far: FAR_ALAN },
	{ far: 1200 },
])("far extent draw/zoom loop between 10% and 15% is measured: $far", async ({ far }) => {
	const r = await arm("lagFlingDense", .1, { axis: "both", infiniteCanvas: true, routed: true, far: true, farVisual: far, rapid: true, frames: 30, distance: 39, pixels: true, zoomCycles: 6, host: farHost() });
	checkArmPatches(`zoom-loop-${far}`, r);
	logFar(`zoom-loop-${far}`, r);
	expect(r.zoomLoop.length, "six draw/zoom/draw/zoom cycles").toBe(12);
	let stored = r.zoomLoop[0].stored - 1;
	for (const c of r.zoomLoop) {
		note(`LAGZOOM cycle=${c.cycle} scaleAtDraw=${c.scaleAtDraw} added=${c.added} stored=${c.stored} roundtrip=${c.roundtrip} ` +
			`roundtripMs=${c.roundtripMs} backingBytes=${c.backingBytes} draw{work=${JSON.stringify(c.draw.drawWork)} gaps=${JSON.stringify(c.draw.gaps)} full=${c.draw.full} repaints=${c.draw.repaints} reallocs=${c.draw.reallocs} paintMs=${c.draw.paintMs} commitMs=${c.draw.commitMs} gapMax=${c.draw.gapMax} cameraOnly=${c.draw.cameraChangesWithoutBand.length}} ` +
			`zoom{${c.zoom.from}->${c.zoom.to} settled=${c.zoom.settled} full=${c.zoom.full} repaints=${c.zoom.repaints} reallocs=${c.zoom.reallocs} paintMs=${c.zoom.paintMs} paintMsMax=${c.zoom.paintMsMax} ` +
			`settleGaps=${JSON.stringify(c.zoom.settleGaps)} settleWork=${JSON.stringify(c.zoom.settleWork)} work=${JSON.stringify(c.zoom.work)} gapMax=${c.zoom.gapMax} gapsOver32=${c.zoom.gapsOver32} late=${c.zoom.lateRepaints}/${c.zoom.lateFull}/${c.zoom.lateMs}ms handleResizes=${c.zoom.handleResizes} bandMoved=${c.zoom.bandMoved} bandResized=${c.zoom.bandResized} ` +
			`visualTop=${Math.round(c.zoom.visualTop)} cameraOnly=${c.zoom.cameraChangesWithoutBand.length} camSyncs=${c.zoom.camera.syncs} overCapPrior=${c.zoom.camera.overCapPrior}}`);
		expect(c.zoom.settled, `cycle ${c.cycle} pinch settled at its target`).toBeCloseTo(c.zoom.to, 2);
		expect(c.added, `cycle ${c.cycle} stroke committed`).toBe(1);
		expect(c.stored, `cycle ${c.cycle} stored count`).toBe(stored + 1);
		stored = c.stored;
		expect(c.roundtrip, `cycle ${c.cycle} saved roundtrip`).toBe(true);
		expect(c.zoom.visualTop, `cycle ${c.cycle} still at the tested offset`).toBeGreaterThan(far * .9);
		note(`LAGZOOM cycle=${c.cycle} longFrames draw=${JSON.stringify(c.drawLongFrames)} zoom=${JSON.stringify(c.zoomLongFrames)}`);
		const longest = Math.max(...c.zoom.settleGaps, ...c.draw.gaps);
		// eslint-disable-next-line no-console
		console.log(`LAGZOOM cycle=${c.cycle} longestFrameMs=${longest}`);
		if (process.env.HW_LAG_WALLTIME === "1") {
			expect.soft(longest, `cycle ${c.cycle} longest frame after the zoom commit or the next stroke`).toBeLessThan(250);
		}
	}
}, 300_000);
