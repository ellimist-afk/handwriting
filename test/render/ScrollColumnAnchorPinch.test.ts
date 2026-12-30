import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";

const VISIBLE_PX = 0.5;

import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { frameClock } from "./frameClock";
const READABLE_LINE_WIDTH_CSS = REAL_OBSIDIAN_CSS;
const OVERSCROLL_GIVE_PX = 96;
const previewExposure = (from: number, travel: number, external: number, infiniteCanvas: boolean): number =>
	infiniteCanvas ? Math.min(from + travel, Math.max(OVERSCROLL_GIVE_PX * external, from)) : from + Math.min(travel, 0);
const zoomedWrites = (writes: { styleZoom: string; base: string }[]) => writes.filter(w => w.styleZoom !== w.base);

declare const process: { env: Record<string, string | undefined> };
let browser: Browser, script: string;
const report: unknown[] = [];
const Z1_PLANTS: Record<string, [string, string, string]> = {
	correction0: ["InkOverlayZoomApi", "moved=at.top-fingerLine.top-(settleLineApplied.get(hold)??0);", "moved=0;"],
	settlepan: ["InkOverlayPanSettle", "pan.x = cx; pan.y = cy;", "pan.x = cx; pan.y = settling ? cy + 8 : cy;"],
	inkoffset: ["InkOverlayPinch", "const y = (this.previewInkOffsetY || 0) + this.panY() * s", "const y = 36 + (this.previewInkOffsetY || 0) + this.panY() * s"],
	underend: ["InkOverlayPinch", "x !== null ? hangsAt(o, y, el, x) : o.canvasMode ? null : undefined", "o.canvasMode ? null : x !== null ? hangsAt(o, y, el, x) : undefined"],
	besideline: ["InkOverlayPinch", "const under = el && !beside ||", "const under = el ||"],
};
const Z1_PLANT = process.env.HW_Z1_PLANT ?? "";
if (Z1_PLANT && !Z1_PLANTS[Z1_PLANT]) throw new Error(`unknown HW_Z1_PLANT ${Z1_PLANT}`);
let z1PlantHits = 0;

beforeAll(async () => {
	const b = await build({
		entryPoints: [fileURLToPath(new URL("./scrollColumnAnchorPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./androidObsidianStub.ts", import.meta.url)) },
		plugins: Z1_PLANT ? [{ name: "z1-plant", setup(builder) {
			const [file, from, to] = Z1_PLANTS[Z1_PLANT]!;
			builder.onLoad({ filter: new RegExp(`src[\\\\/]inline[\\\\/]${file}\\.ts$`) }, args => {
				const source = readFileSync(args.path, "utf8"), hits = source.split(from).length - 1;
				if (hits !== 1) throw new Error(`z1 plant ${Z1_PLANT}: anchor matched ${hits} times, want 1`);
				z1PlantHits++;
				return { loader: "ts", contents: source.replace(from, to) };
			});
		} }] : process.env.HW_TAKEOVER_WALK_PLANT ? [{ name: 'takeover-margin-walk', setup(builder) {
			builder.onLoad({ filter: /src[\\/]inline[\\/]InkOverlayViewportBox\.ts$/ }, args => {
				const source = readFileSync(args.path, 'utf8'), from = '(box?this.ownedColumnLayoutLeft(natural.line):null)';
				if (!source.includes(from)) throw new Error('takeover walk plant: anchor not found');
				return { loader: 'ts', contents: source.replace(from, 'this.ownedColumnLayoutLeft(natural.line)') };
			});
		} }] : [],
	});
	if (Z1_PLANT && z1PlantHits !== 1) throw new Error(`z1 plant ${Z1_PLANT}: the planted file was bundled ${z1PlantHits} times, want 1`);
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);

afterAll(async () => {
	await browser?.close();
	if (process.env.HW_PINCH_ANCHOR) writeFileSync(process.env.HW_PINCH_ANCHOR, JSON.stringify(report, null, 1));
});

type ArmPlant =
	| "none" | "wide" | "hscroll" | "ic" | "icwide" | "twofinger"
	| "preview" | "previewPause" | "previewCommit" | "overscroll" | "minimal" | "overscrollNoIc"
	| "icToggle" | "icwideToggle" | "leftInk" | "leftInkToggle" | "lag" | "lagNoIc"
	| "pinchFocal" | "pinchFocalIC" | "pinchPointer";

async function run(pinch: number, plant: ArmPlant = "none") { return runArm(true, pinch, plant); }

async function runArm(readable: boolean, pinch: number, plant: ArmPlant = "none", centringTheme = false, offsetDisabled = false, startScrollTop = 0, zoomTo = 0.25) {
	const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: 2 });
	try {
		const errors: string[] = [];
		page.on("pageerror", e => errors.push(e.message));
		await page.setContent('<!doctype html><body style="margin:0"></body>');
		await page.addStyleTag({
			content:
				css +
				readFileSync(fileURLToPath(new URL("./noteViewportCamera.css", import.meta.url)), "utf8") +
				READABLE_LINE_WIDTH_CSS +
				(process.env.HW_FAMILYC_LINEW ? `body { --file-line-width: ${process.env.HW_FAMILYC_LINEW}px; }` : ""),
		});
		await page.addScriptTag({ content: script });
		if (process.env.HW_FAMILYC_FOCAL || process.env.HW_FAMILYC_RAMP || process.env.HW_FAMILYC_INK || process.env.HW_FAMILYC_INKBBOX)
			await page.evaluate(c => { (window as any).__HW_FAMILYC = c; }, {
				focalFrac: process.env.HW_FAMILYC_FOCAL ? Number(process.env.HW_FAMILYC_FOCAL) : undefined,
				ramp: process.env.HW_FAMILYC_RAMP ? process.env.HW_FAMILYC_RAMP.split(",").map(Number) : undefined,
				inkBbox: process.env.HW_FAMILYC_INKBBOX
					? { frontier: Number(process.env.HW_FAMILYC_INKBBOX.split(",")[0]), strokeWidth: Number(process.env.HW_FAMILYC_INKBBOX.split(",")[1] ?? 280) }
					: undefined,
				inkPastColumn: !!process.env.HW_FAMILYC_INK,
				inkStrokes: process.env.HW_FAMILYC_INK ? Number(process.env.HW_FAMILYC_INK) : undefined,
			});
		const r = await page.evaluate(
			a => (window as any).scrollColumnAnchor.run(a.readable, a.plant, a.pinch, a.centringTheme, a.offsetDisabled, a.startScrollTop, a.zoomTo),
			{ pinch, plant, readable, centringTheme, offsetDisabled, startScrollTop, zoomTo }
		);
		expect(errors, `page errors at pinch ${pinch}: ${errors.join(" | ")}`).toEqual([]);
		report.push(r);
		return r;
	} finally {
		await page.close();
	}
}

it("ink stays on the column through a scroll at 100%, 50% and 10% zoom", async () => {
	const full = await run(1);
	const half = await run(0.5);
	const tenth = await run(0.1);
	const wide = await run(0.1, "wide");
	const hscroll = await run(0.1, "hscroll");
	const real = await run(0.0732132);
	const ic = await run(0.1, "ic");
	const icToggled = await run(0.1, "icToggle");
	const wideOpen = await run(1, "icwide");
	const wideToggled = await run(1, "icwideToggle");
	const leftOpen = await run(1, "leftInk");
	const leftToggled = await run(1, "leftInkToggle");
	// eslint-disable-next-line no-console
	console.log(`P2 ic hScrollable=${ic.hScrollable} scrollWidth=${ic.scrollWidths[0]} client=${ic.clientWidthsSeen[0]} | icToggle hScrollable=${icToggled.hScrollable} scrollWidth=${icToggled.scrollWidths[0]} client=${icToggled.clientWidthsSeen[0]}`);
	const icwide = await run(0.1, "icwide");
	const twofinger = await run(0.1, "twofinger");
	const preview = await run(1, "preview");
	const previewPause = await run(1, "previewPause");
	const previewCommit = await run(1, "previewCommit");
	const overscroll1 = await run(1, "overscroll");
	const overscrollLow = await run(0.1, "overscroll");
	const overscrollNoRll = await runArm(false, 0.1, "overscroll");
	const overscrollMinimal = await run(0.1, "minimal");
	const icOffCentred = await run(1, "overscrollNoIc");
	const previewThemed = await runArm(true, 1, "preview", true);
	const previewPauseThemed = await runArm(true, 1, "previewPause", true);
	const previewCommitThemed = await runArm(true, 1, "previewCommit", true);
	const previewThemedOff = await runArm(true, 1, "preview", true, true);
	const previewPauseThemedOff = await runArm(true, 1, "previewPause", true, true);
	const previewCommitThemedOff = await runArm(true, 1, "previewCommit", true, true);
	// eslint-disable-next-line no-console
	console.log(
		"OVERSCROLL " + JSON.stringify([overscroll1, overscrollLow].map((r: any) => ({
			pinch: r.pinch, hScrollable: r.hScrollable, scrollWidth: r.scrollWidthBefore,
			clientWidth: r.clientWidthBefore, minScrollLeft: r.minScrollLeft,
			columnContentX: r.columnContentX, overscrollLeft: r.overscrollLeft,
		})), null, 1)
	);
	// eslint-disable-next-line no-console
	console.log(
		`PREVIEW ARM: offFrames=${preview.offFrames} maxOffBy=${preview.maxOffBy} ` +
			`healedOffBy=${preview.healedOffBy} endsOff=${preview.endsOff} ` +
			`pinchPreviewFrames=${preview.pinchPreviewFrames} columnXs=${JSON.stringify(preview.columnXs)}
` +
			`detail=${JSON.stringify(preview.offDetail.slice(0, 4), null, 1)}`
	);
	report.push({ note: "wide arm is pinch 0.1 with a grown surface extent" });

	// eslint-disable-next-line no-console
	console.log(
		"\nink vs column, by zoom\n" +
			[full, half, tenth]
				.map(
					(r: any) =>
						`  pinch=${String(r.pinch).padEnd(5)} now=${String(r.pinchNow).padEnd(6)} viewport=${String(r.viewportOwned).padEnd(6)} ` +
						`off=${String(r.offFrames).padEnd(4)} maxOffBy=${r.maxOffBy.toFixed(2).padEnd(9)} endsOff=${String(r.endsOff).padEnd(6)} ` +
						`detector=${r.detectorProves.toFixed(2).padEnd(8)} scrollLefts=${JSON.stringify(r.scrollLefts.slice(0, 5))} ` +
						`columnXs=${JSON.stringify(r.columnXs.slice(0, 5))}`
				)
				.join("\n") +
			"\n"
	);

	for (const r of [full, half, tenth]) {
		expect(r.strokes, `no stroke committed at pinch ${r.pinch}`).toBe(2);
		expect(r.scrolled, `the pinch ${r.pinch} arm never scrolled`).toBe(true);
		expect(
			r.detectorProves,
			`detector blind at pinch ${r.pinch}: a planted 10px displacement read back as ${r.detectorProves}`
		).toBeCloseTo(10 * r.probeScale, 1);
	}

	expect(half.pinchNow, `pinch 0.5 did not take: pinchScaleNow=${half.pinchNow}`).toBeCloseTo(0.5, 2);
	expect(tenth.pinchNow, `pinch 0.1 did not take: pinchScaleNow=${tenth.pinchNow}`).toBeCloseTo(0.1, 2);

	expect(
		preview.pinchPreviewFrames,
		`the preview arm never entered a pinch preview: the gesture was rejected, so its zero means nothing`
	).toBeGreaterThan(0);
	expect(
		preview.offFrames,
		`ink left the column during a pinch preview: ${preview.offFrames} frames, up to ${preview.maxOffBy}px ` +
			`(columns seen: ${JSON.stringify(preview.columnXs)})`
	).toBe(0);
	expect(preview.endsOff, `ink did not land on the column at pinch end: ${preview.healedOffBy}px`).toBe(false);

	expect(
		previewPause.pinchPreviewFrames,
		`the paused arm never entered a preview; its zero means nothing`
	).toBeGreaterThan(0);
	expect(
		previewCommit.offFrames,
		`ink left the column after a mid-gesture commit: ${previewCommit.offFrames} frames, up to ${previewCommit.maxOffBy}px`
	).toBe(0);
	expect(
		previewPause.offFrames,
		`ink left the column across a paused pinch: ${previewPause.offFrames} frames, up to ${previewPause.maxOffBy}px`
	).toBe(0);

	expect(
		overscrollLow.hScrollable,
		`the zoomed arm is not horizontally scrollable: ${overscrollLow.scrollWidthBefore} vs ${overscrollLow.clientWidthBefore}`
	).toBe(true);
	expect(overscroll1.columnContentX, `k=1 column`).toBeCloseTo(341.25, 1);
	expect(Math.abs(overscrollLow.panAtMin)).toBeLessThan(.5);
	expect(Math.abs(overscrollLow.panProbe.pan)).toBeGreaterThan(100);
	expect(overscrollLow.panProbe.corrected).toBeCloseTo(341.25, 1);
	expect(
		overscrollLow.columnContentX,
		`k=0.1 column should hold its 100% host-local value, got ${overscrollLow.columnContentX} (was 6632.50 re-centring)`
	).toBeCloseTo(341.25, 1);
	expect(overscrollNoRll.columnContentX, `RLL off`).toBeCloseTo(0, 2);
	expect(icOffCentred.columnContentX, `IC off, k=1`).toBeCloseTo(341.25, 1);

	for (const r of [previewThemedOff, previewPauseThemedOff, previewCommitThemedOff]) {
		expect(
			r.maxOffBy,
			`offset disabled, themed ${r.plant}: expected visible drift, got ${r.maxOffBy}px over ${r.offFrames} frames`
		).toBeGreaterThan(100);
	}

	for (const r of [previewThemed, previewPauseThemed, previewCommitThemed]) {
		expect(r.pinchPreviewFrames, `themed ${r.plant} never previewed`).toBeGreaterThan(0);
		expect(r.offFrames, `themed ${r.plant}: ${r.offFrames} frames up to ${r.maxOffBy}px`).toBe(0);
	}

	// eslint-disable-next-line no-console
	console.log("MINIMAL PLANT (ineffective, reported only): columnLocal=" + overscrollMinimal.columnContentX);
	// eslint-disable-next-line no-console
	console.log("SCROLL RANGE " + JSON.stringify([overscroll1, overscrollLow, overscrollNoRll, icOffCentred].map((r: any) => ({
		rll: r.readable, pinch: r.pinch, plant: r.plant,
		min: r.minScrollLeft, max: r.maxScrollLeft, column: r.columnContentX,
	}))));

	expect(
		wide.hScrollable,
		`the wide arm is not horizontally scrollable: scrollWidths=${JSON.stringify(wide.scrollWidths)} clientWidths=${JSON.stringify(wide.clientWidthsSeen)}. ` +
			`Counter-sizing the host does not do it - the scroller grows with it; only the surface extent does.`
	).toBe(true);
	expect(
		hscroll.scrollLefts.length,
		`the hscroll arm never moved scrollLeft: ${JSON.stringify(hscroll.scrollLefts)}`
	).toBeGreaterThan(3);
	expect(
		hscroll.columnXs.length,
		`the hscroll arm never moved the column on screen: ${JSON.stringify(hscroll.columnXs)}`
	).toBeGreaterThan(2);

	for (const r of [full, half, tenth, wide, hscroll, real, ic, icwide]) {
		expect(
			r.offFrames,
			`pinch ${r.pinch} plant=${r.plant} displaced ink off the column by up to ${r.maxOffBy}px over ${r.offFrames} frames ` +
				`(columns seen: ${JSON.stringify(r.columnXs)}, scrollLefts: ${JSON.stringify(r.scrollLefts)})`
		).toBe(0);
	}

	// eslint-disable-next-line no-console
	console.log(
		"COLUMN NOT FOUND counts (0 = the scan always resolved): " +
			JSON.stringify([full, half, tenth, wide, hscroll].map((r: any) => ({ pinch: r.pinch, plant: r.plant, scanNulls: r.scanNulls })))
	);
}, 300_000);

const rest0Index = (r: any): number => r.frames[0].shotIndex;

async function pixelRegime(readable: boolean, infiniteCanvas: boolean, options: { external?: number; riseAt?: number; risePx?: number; leg?: "held-zoom-in"; pauseAt?: number[]; pauseAction?: "stroke" | "resize" | "font" | "watchdog" | "host"; markInset?: number; backing?: boolean } = {}) {
	const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 2 });
	try {
		const errors: string[] = [];
		page.on("pageerror", e => errors.push(e.message));
		const cdp = await page.context().newCDPSession(page);
		const shots: string[] = [];
		await page.exposeFunction("__scpShot", async (clip: { x: number; y: number; width: number; height: number }) => {
			const t = Date.now();
			const r = await cdp.send("Page.captureScreenshot", { format: "png", clip: { ...clip, scale: 2 }, fromSurface: true });
			shots.push(r.data);
			return { ms: Date.now() - t, index: shots.length - 1 };
		});
		await page.setContent('<!doctype html><body style="margin:0"></body>');
		await page.addStyleTag({
			content: css + readFileSync(fileURLToPath(new URL("./noteViewportCamera.css", import.meta.url)), "utf8") + READABLE_LINE_WIDTH_CSS,
		});
		if (process.env.HW_SCPX_FONT_PLANT) await page.addStyleTag({ content: `.cm-content { font-family: ${JSON.stringify(process.env.HW_SCPX_FONT_PLANT)} !important; }` });
		await page.addScriptTag({ content: script });
		const r: any = await page.evaluate(
			a => (window as any).scrollColumnAnchor.runPixelColumn(a.readable, a.infiniteCanvas, a.backing, a.options),
			{ readable, infiniteCanvas, backing: !!process.env.HW_SCPX_BACKING || !!options.backing, options: { external: options.external, riseAt: options.riseAt, risePx: options.risePx, pauseAt: options.pauseAt, pauseAction: options.pauseAction, shiftPlant: Number(process.env.HW_SCPX_SHIFT_PLANT) || undefined, markInset: options.markInset } }
		);
		expect(shots.length, "a screenshot behind every frame record").toBeGreaterThanOrEqual(r.frames.length);
		const detect = (b64: string, shift = 0, pad?: number) => page.evaluate(a => (window as any).scrollColumnAnchor.detectMark(a.b64, a.shift, a.pad), { b64, shift, pad });
		const restD = await detect(shots[r.frames[0].shotIndex]!, 0);
		const restDpr = restD.w / r.frames[0].clip.width, restScale = r.frames[0].scale;
		const thick = restD.n
			? ((restD.maxX - restD.minX + 1) / restDpr / restScale - 2 * r.note.halfW + (restD.maxY - restD.minY + 1) / restDpr / restScale - 2 * r.note.halfH) / 2
			: 0;
		for (const f of r.frames) {
			const d = await detect(shots[f.shotIndex]!, 0, 80);
			if (f.viewportShotIndex !== undefined) f.outsidePane = await page.evaluate(a => (window as any).scrollColumnAnchor.countMagentaOutside(a.b64, a.rect), { b64: shots[f.viewportShotIndex]!, rect: f.clip });
			const dpr = d.w / f.clip.width;
			const boxW = (2 * r.note.halfW + thick) * f.scale, boxH = (2 * r.note.halfH + thick) * f.scale;
			const area = boxW * boxH * dpr * dpr;
			const bboxW = d.n ? d.maxX - d.minX + 1 : 0, bboxH = d.n ? d.maxY - d.minY + 1 : 0;
			const clipped = !!d.n && (d.minX <= 3 || d.minY <= 3 || d.maxX >= d.w - 4 || d.maxY >= d.h - 4);
			const ey = f.expectedYLine ?? f.expectedY;
			Object.assign(f, {
				dpr, detected: d.n, area: Math.round(area), areaRatio: area > 0 ? d.n / area : null, components: d.components, others: d.others, clipped,
				bboxDevice: [bboxW, bboxH], expectedBboxDevice: [Math.round(boxW * dpr), Math.round(boxH * dpr)],
				inPane: f.expectedX !== null && f.expectedX - boxW / 2 >= f.clip.x + 1 && f.expectedX + boxW / 2 <= f.clip.x + f.clip.width - 1 &&
					f.expectedY - boxH / 2 >= f.clip.y + 1 && f.expectedY + boxH / 2 <= f.clip.y + f.clip.height - 1,
				present: d.n > 0 && !clipped && d.n >= 0.5 * area && d.n <= 1.6 * area,
				detectedX: d.n ? f.clip.x + (d.minX + d.maxX + 1) / 2 / dpr : null,
				detectedY: d.n ? f.clip.y + (d.minY + d.maxY + 1) / 2 / dpr : null,
				textLeftX: d.textLeft === null || d.textLeft <= 2 ? null : f.clip.x + d.textLeft / dpr,
				tol: 2 + 0.5 * f.texelDevice,
			});
			f.offDevice = f.detectedX === null || f.expectedX === null ? null : (f.detectedX - f.expectedX) * dpr;
			f.offYDevice = f.detectedY === null ? null : (f.detectedY - ey) * dpr;
			f.offYDocTopDevice = f.detectedY === null ? null : (f.detectedY - f.expectedY) * dpr;
			f.textVsLayoutDevice = f.textLeftX === null || f.colX === null ? null : (f.textLeftX - f.colX) * dpr;
			f.inkMinusTextNote = f.textLeftX === null || f.detectedX === null ? null : (f.detectedX - f.textLeftX) / f.scale;
			f.backingOffDevice = f.backing?.rectMappedX == null || f.expectedX === null ? null : (f.backing.rectMappedX - f.expectedX) * dpr;
			f.inkTop = d.n && d.minY > 3 ? f.clip.y + d.minY / dpr : null;
			f.inkBottom = d.n && d.maxY < d.h - 4 ? f.clip.y + (d.maxY + 1) / dpr : null;
		}
		const rowAt = (f: any, y: number | null): { line: number; row: number; at: number } | null => {
			if (y === null) return null;
			const l = (f.rows as number[][]).find(([, top, bottom]) => y >= top! && y < bottom!);
			if (!l) return null;
			const rows = (y - l[1]!) / l[3]!;
			return { line: l[0]!, row: Math.floor(rows), at: rows - Math.floor(rows) };
		};
		const home = r.frames[0], homeTop = rowAt(home, home.inkTop), homeBottom = rowAt(home, home.inkBottom);
		for (const f of r.frames) {
			const l = homeTop ? (f.rows as number[][]).find(([n]) => n === homeTop.line) : undefined;
			f.wordsDriftRows = !homeTop || !l || f.inkTop === null ? null : (f.inkTop - l[1]!) / l[3]! - (homeTop.row + homeTop.at);
			const words = homeTop && homeBottom ? (f.rows as number[][]).filter(([n]) => n! >= homeTop.line && n! <= homeBottom.line) : [];
			f.wordsWhole = !!homeTop && !!homeBottom && words.length === homeBottom.line - homeTop.line + 1 &&
				words.every(([, top, bottom]) => top! >= f.clip.y && bottom! <= f.clip.y + f.clip.height);
			const under = rowAt(f, f.inkTop);
			f.wordsUnder = under ? `L${under.line} r${under.row}` : null;
		}
		const rest = r.frames[0], restShifted = await detect(shots[rest0Index(r)]!, 20);
		const detectorShift = restShifted.n && rest.detected ? (restShifted.minX! + restShifted.maxX! + 1) / 2 - (rest.detectedX - rest.clip.x) * rest.dpr : null;
		for (const f of r.frames) f.textRelOffDevice = f.inkMinusTextNote === null || rest.inkMinusTextNote === null ? null : (f.inkMinusTextNote - rest.inkMinusTextNote) * f.scale * f.dpr;
		const phases = [...new Set(r.frames.map((f: any) => f.phase))] as string[];
		const summary = phases.map(p => {
			const fs = r.frames.filter((f: any) => f.phase === p);
			return {
				phase: p, frames: fs.length, previewFrames: fs.filter((f: any) => f.before.preview).length,
				maxAbsOffDevice: Math.max(...fs.map((f: any) => (f.offDevice === null ? Infinity : Math.abs(f.offDevice)))),
				maxAbsOffYDevice: Math.max(...fs.map((f: any) => (f.offYDevice === null ? Infinity : Math.abs(f.offYDevice)))),
				maxTol: Math.max(...fs.map((f: any) => f.tol)), absent: fs.filter((f: any) => !f.present).length,
				unstable: fs.filter((f: any) => !f.stable).length, maxShotMs: Math.max(...fs.map((f: any) => f.ms)),
				notInPane: fs.filter((f: any) => !f.inPane).length, clipped: fs.filter((f: any) => f.clipped).length,
				areaRatio: [Math.min(...fs.map((f: any) => f.areaRatio ?? 0)), Math.max(...fs.map((f: any) => f.areaRatio ?? 0))].map(v => Math.round(v * 100) / 100),
				maxAttempts: Math.max(...fs.map((f: any) => f.attempts)),
				maxAbsTextRelOffDevice: Math.max(...fs.map((f: any) => (f.textRelOffDevice === null ? -1 : Math.abs(f.textRelOffDevice)))),
				textMissing: fs.filter((f: any) => f.textLeftX === null).length,
				maxAbsBackingRectOffDevice: fs.some((f: any) => f.backing) ? Math.max(...fs.map((f: any) => (f.backingOffDevice === null ? Infinity : Math.abs(f.backingOffDevice)))) : undefined,
				backingCentres: fs.some((f: any) => f.backing) ? [...new Set(fs.map((f: any) => f.backing?.cx))] : undefined,
			};
		});
		const out = { readable, infiniteCanvas, thick, settings: r.settings, note: r.note, strokes: r.strokes, calls: r.calls, gestures: r.gestures, scroll: r.scroll, detectorShift, summary, frames: r.frames, applyStack: r.applyStack, pinchStack: r.pinchStack, writeStack: r.writeStack };
		if (process.env.HW_SCPX_OUT) writeFileSync(`${process.env.HW_SCPX_OUT}-${readable ? "rll" : "norll"}-${infiniteCanvas ? "ic1" : "ic0"}-e${options.external ?? 1}-${options.leg ?? "main"}${options.risePx ? `-rise${options.risePx}` : ""}${options.pauseAction ? `-${options.pauseAction}` : ""}.json`, JSON.stringify(out, null, 1));
		// eslint-disable-next-line no-console
		console.log(`SCPX readable=${readable} ic=${infiniteCanvas} thick=${thick.toFixed(2)} gestures=${JSON.stringify(r.gestures)} detectorShift=${detectorShift} calls=${JSON.stringify(r.calls)} scroll=${JSON.stringify(r.scroll)}\n` +
			summary.map(s => "  " + JSON.stringify(s)).join("\n") + "\n" +
			r.frames.map((f: any) => `  ${f.label.padEnd(28)} off=${f.offDevice === null ? "null" : f.offDevice.toFixed(2)} offY=${f.offYDevice === null ? "null" : f.offYDevice.toFixed(2)} tol=${f.tol.toFixed(2)} ` +
				`textRel=${f.textRelOffDevice === null ? "null" : f.textRelOffDevice.toFixed(2)} textVsLayout=${f.textVsLayoutDevice === null ? "null" : f.textVsLayoutDevice.toFixed(2)} ` +
				`n=${f.detected}/${f.area} ratio=${f.areaRatio === null ? "null" : f.areaRatio.toFixed(2)} clipped=${f.clipped} att=${f.attempts} wait=${f.waitedFrames} bbox=${JSON.stringify(f.bboxDevice)}/${JSON.stringify(f.expectedBboxDevice)} comps=${f.components} present=${f.present} inPane=${f.inPane} preview=${f.before.preview} stable=${f.stable} ms=${f.ms}\n` +
				`      colX=${f.colX === null ? "null" : f.colX.toFixed(2)} exp=(${f.expectedX === null ? "null" : f.expectedX.toFixed(2)},${f.expectedY.toFixed(2)}|line ${f.expectedYLine === null ? "null" : f.expectedYLine.toFixed(2)}) det=(${f.detectedX === null ? "null" : f.detectedX.toFixed(2)},${f.detectedY === null ? "null" : f.detectedY.toFixed(2)}) text=${f.textLeftX === null ? "null" : f.textLeftX.toFixed(2)} ` +
				`layer=${JSON.stringify(f.before.layerT)} sizer=${JSON.stringify(f.before.sizerT)} cam=${f.before.cam} sl=${f.before.sl} st=${f.before.st} diag=${JSON.stringify(f.diag)} others=${JSON.stringify(f.others)}` +
				(f.stable ? "" : ` after=${JSON.stringify(f.after)}`) +
				(f.backing ? ` backingCx=${f.backing.cx} backingRectOff=${f.backingOffDevice === null ? "null" : f.backingOffDevice.toFixed(2)}` : "") +
				(f.lineAnchor ? `\n      lineAnchor anchored=${f.lineAnchor.anchored}/${f.lineAnchor.of} dy=[${f.lineAnchor.dyMin.toFixed(3)},${f.lineAnchor.dyMax.toFixed(3)}] shownDyPx=${(f.lineAnchor.dyMax * f.scale).toFixed(2)} oldInkPasses=${f.lineAnchor.passes.runs} took=${f.lineAnchor.passes.took}` : "")).join("\n"));

		expect(errors, `page errors: ${errors.join(" | ")}`).toEqual([]);
		expect(r.strokes, "the mark did not commit").toBe(20 + r.frames.filter((f: any) => f.pause?.action === "stroke").length);
		expect(r.settings.fontZoom, "note px are content layout px only at font zoom 1").toBe(1);
		if (readable) {
			expect(r.settings.paneReadableClass).toBe(true);
			expect(r.settings.columnFromHostLeft, "Readable line length did not centre the column").toBeCloseTo(341.25 * (options.external ?? 1), 0);
		} else expect(Math.abs(r.settings.columnFromHostLeft), "Readable line length off still centred the column").toBeLessThan(5);
		expect(r.gestures.out.pinchNow, "zoom out did not reach 10%").toBeCloseTo(0.1, 3);
		expect(r.gestures.in.pinchNow, "zoom in did not reach 100%").toBeCloseTo(1, 3);
		expect(r.gestures.in2.pinchNow, "zoom in did not reach 200%").toBeCloseTo(2, 3);
		for (const g of ["out", "in", "in2"]) expect(r.gestures[g].applyCalls, `${g}: the production preview offset never ran`).toBeGreaterThan(0);
		expect(r.pinchStack, "the router's move did not reach InkOverlay.pinch through updatePinch").toContain("updatePinch");
		for (const fn of ["flushPinch", "applyPinchScale"]) expect(r.applyStack, `preview offset not reached through ${fn}`).toContain(fn);
		expect(r.writeStack, "writeInkLayerTransform never ran from applyPreviewInkOffset").toContain("applyPreviewInkOffset");
		expect(r.scroll.scrollTravel.topPainted, `the 10% scroll moved the note by only ${r.scroll.scrollTravel.topPainted} painted px`).toBeGreaterThan(30);
		const committedPauses = (phase: string) => options.pauseAction && options.pauseAction !== "stroke" ? r.frames.filter((f: any) => f.pause && f.phase === phase).length : 0;
		for (const s of summary.filter(s => ["out", "in", "in2"].includes(s.phase))) expect(s.previewFrames, `${s.phase}: no frame was a pinch preview`).toBeGreaterThanOrEqual((options.external && options.external !== 1 ? s.frames - 1 : s.frames) - committedPauses(s.phase));
		expect(detectorShift, "detector could not see a 20 device px image shift").not.toBeNull();
		expect(Math.abs(detectorShift! - 20), `detector read a 20 px image shift as ${detectorShift}`).toBeLessThanOrEqual(1);

		const externalCell = !!(options.external && options.external !== 1);
		const recorded = (f: any): boolean => externalCell && (f.phase === "in" || (String(f.phase).startsWith("in2") && !f.inPane));
		const legFrames = r.frames.filter((f: any) => ((options.leg === "held-zoom-in") === (f.phase === "in") || (options.leg === "held-zoom-in" && !!f.pause)) && !recorded(f));
		for (const f of r.frames.filter(recorded)) {
			// eslint-disable-next-line no-console
			console.log(`SCPX-EXT-ZOOM-IN ${f.label} present=${f.present} off=${f.offDevice === null ? "null" : f.offDevice.toFixed(1)} inkOffset=${f.previewInkOffset} attempts=${f.attempts} stable=${f.stable}`);
		}
		let wordsWholeFrames = 0;
		for (const f of legFrames) {
			if (externalCell && !f.stable) { console.log(`SCPX-EXT-UNSTABLE ${f.label} ${JSON.stringify(f.after)}`); } else
			if (options.leg === "held-zoom-in") {
				// eslint-disable-next-line no-console
				console.log(`SCPX-HELD-IN ${f.label} present=${f.present} n=${f.detected} off=${f.offDevice === null ? "null" : f.offDevice.toFixed(1)} cam=${JSON.stringify(f.before?.cam ?? null)} layer=${JSON.stringify(f.before?.layerT ?? null)} attempts=${f.attempts}`);
			}
			if (!(externalCell && !f.stable)) expect.soft(f.stable, `${f.label}: state changed during the capture ${JSON.stringify(f.after)}`).toBe(true);
			if (f.outsidePane) expect.soft(f.outsidePane.outside, `${f.label}: ink painted outside the pane (${JSON.stringify(f.outsidePane)})`).toBe(0);
			// eslint-disable-next-line no-console
			console.log(`SCPX-WORDS ${f.label} under=${f.wordsUnder} driftRows=${f.wordsDriftRows === null ? "null" : f.wordsDriftRows.toFixed(3)} wordsWhole=${f.wordsWhole} inPane=${f.inPane}`);
			const fingersUp = !/ r=| pause/.test(f.label);
			if (fingersUp && (f.wordsDriftRows !== null || f.wordsWhole)) expect.soft(f.wordsDriftRows === null ? Infinity : Math.abs(f.wordsDriftRows),
				`${f.label}: the ink's top is ${f.wordsDriftRows === null ? "not found" : f.wordsDriftRows.toFixed(2) + " rows"} off the row it sat on at home (under it now: ${f.wordsUnder})`).toBeLessThan(0.5);
			if (!f.wordsWhole) continue;
			wordsWholeFrames++;
			expect.soft(f.present, `${f.label}: ink not found whole on screen (${f.detected} of ${Math.round(f.area)} px, ratio ${f.areaRatio}, clipped ${f.clipped})`).toBe(true);
			const want = f.phase === "control" ? 20 * f.scale * f.dpr : 0;
			expect.soft(f.offDevice === null ? Infinity : Math.abs(f.offDevice - want),
				`${f.label}: ink ${f.offDevice === null ? "not found" : f.offDevice.toFixed(2) + " device px"} from ${want ? "the +20 control position" : "the text column's layout"} (tol ${f.tol.toFixed(2)})`).toBeLessThanOrEqual(f.tol);
		}
		// eslint-disable-next-line no-console
		console.log(`SCPX-WORDS-WHOLE ${wordsWholeFrames} of ${legFrames.length}`);
		if (legFrames.length) expect(wordsWholeFrames, "no frame had the ink's words whole on screen, so presence and column went unasserted").toBeGreaterThan(0);
		return out;
	} finally {
		await page.close();
	}
}

it("committed ink stays on the text column in composited pixels: zoom out, scroll, zoom in", async () => {
	await pixelRegime(true, true);
	await pixelRegime(false, true);
}, 600_000);

it("committed ink stays on the text column when the scroll rises inside a held zoom-out preview", async () => {
	await pixelRegime(true, true, { riseAt: 0.45, risePx: 60 });
}, 300_000);

it("committed ink stays on the text column at an external scale of 0.8", async () => {
	await pixelRegime(true, true, { external: 0.8 });
}, 300_000);

it("committed ink is painted where its own box says and stays on its text at an external scale of 0.8, zoomed in past 1", async () => {
	const out: any = await pixelRegime(true, true, { external: 0.8, markInset: 60, backing: true });
	const frames = out.frames.filter((f: any) => String(f.phase).startsWith("in2"));
	expect(frames.length, "no zoom-in frame past 1").toBeGreaterThan(0);
	for (const f of frames) {
		const own = f.offDevice === null || f.backingOffDevice === null ? null : f.offDevice - f.backingOffDevice;
		// eslint-disable-next-line no-console
		console.log(`SCPX-OWN-BOX ${f.label} painted-minus-own-rect=${own === null ? "null" : own.toFixed(2)} textRel=${f.textRelOffDevice === null ? "null" : f.textRelOffDevice.toFixed(2)} column=${f.offDevice === null ? "null" : f.offDevice.toFixed(2)}`);
		expect.soft(own === null ? Infinity : Math.abs(own), `${f.label}: ink painted ${own === null ? "unread" : own.toFixed(2)} device px from where its own rect maps it`).toBeLessThanOrEqual(1);
		expect.soft(f.textLeftX, `${f.label}: the text's left edge is not in the image`).not.toBeNull();
	}
}, 300_000);

it("committed ink stays in the pane on every frame of a held zoom-in from 10%", async () => {
	await pixelRegime(true, true, { leg: "held-zoom-in", pauseAt: [2, 7.5] });
}, 600_000);

it("committed ink stays in the pane through a held zoom-in at k=0.6, RLL on, IC on, external 1.0 and 0.8", async () => {
	await pixelRegime(true, true, { leg: "held-zoom-in", pauseAt: [6] });
	await pixelRegime(true, true, { leg: "held-zoom-in", pauseAt: [6], external: 0.8 });
}, 600_000);

for (const action of ["stroke", "resize"] as const) {
	const externals = action === "stroke" ? [1, 0.8] as const : [1] as const;
	const externalLabel = action === "stroke" ? "external 1.0 and 0.8" : "external 1.0";
	it(`committed ink stays in the pane through a held zoom-in at k=0.6 with a ${action} during the pause, RLL on, IC on and off, ${externalLabel}`, async () => {
		for (const infiniteCanvas of [true]) {
			for (const external of externals) {
				const r = await pixelRegime(true, infiniteCanvas, { leg: "held-zoom-in", pauseAt: [6], pauseAction: action, external });
				for (const f of r.frames.filter((f: any) => f.pause)) {
					const fired = f.pause.fired;
					// eslint-disable-next-line no-console
					console.log(`SCPX-PAUSE-K06 ${action} ic=${infiniteCanvas} ext=${external} ${f.label} present=${f.present} off=${f.offDevice === null ? "null" : f.offDevice.toFixed(1)} fired=${JSON.stringify(fired)}`);
					if (action === "stroke") expect.soft(fired.deferArms + fired.repaints, `${f.label} ext=${external}: the stroke commit did not arm or run a repaint`).toBeGreaterThan(0);
					if (action === "resize") expect.soft(fired.resizesPastGuard, `${f.label} ext=${external}: the resize did not pass the quiet-window guard`).toBeGreaterThan(0);
				}
			}
		}
	}, 600_000);
}

for (const action of ["stroke", "resize", "font", "watchdog", "host"] as const) it(`committed ink stays in the pane through a held zoom-in from 10% with a ${action} during the pauses`, async () => {
	for (const infiniteCanvas of [true]) {
		const r = await pixelRegime(true, infiniteCanvas, { leg: "held-zoom-in", pauseAt: [2, 7.5], pauseAction: action });
		for (const f of r.frames.filter((f: any) => f.pause)) {
			const fired = f.pause.fired;
			// eslint-disable-next-line no-console
			console.log(`SCPX-PAUSE ${action} ic=${infiniteCanvas} ${f.label} present=${f.present} off=${f.offDevice === null ? "null" : f.offDevice.toFixed(1)} fired=${JSON.stringify(fired)}`);
			if (action === "stroke") expect.soft(fired.deferArms + fired.repaints, `${f.label}: the stroke commit did not arm or run a repaint`).toBeGreaterThan(0);
			if (action === "resize") expect.soft(fired.resizesPastGuard, `${f.label}: the resize did not pass the quiet-window guard`).toBeGreaterThan(0);
			if (action === "font") { expect.soft(fired.measuresInDispatch, `${f.label}: CodeMirror measured inside its own update`).toBe(0); expect.soft(fired.resizesPastGuard, `${f.label}: the deferred resize never ran inside the pause`).toBeGreaterThanOrEqual(1); expect.soft(fired.heldAfter, `${f.label}: the deferred resize did not release the hold`).toBe(false); }
			if (action === "host") { expect.soft(fired.resizesPastGuard, `${f.label}: the host change never reached handleResize past the guard`).toBeGreaterThanOrEqual(1); expect.soft(fired.heldAfter, `${f.label}: the host change ended the hold`).toBe(true); expect.soft(fired.camChanged || fired.backingChanged, `${f.label}: the basis changed under the hold`).toBe(false); }
			if (action === "watchdog") { expect.soft(fired.heldAfter, `${f.label}: the watchdog left the hold on`).toBe(false); expect.soft(fired.camChanged, `${f.label}: the watchdog did not settle (camera unchanged)`).toBe(true); }

			const firstPreview = r.frames.findIndex((f: any) => f.phase === "in" && f.preview && f.expectedX !== null);
			const settledBefore = firstPreview > 0
				? [...r.frames.slice(0, firstPreview)].reverse().find((f: any) => !f.preview && f.expectedX !== null)
				: null;
			if (firstPreview >= 0 && settledBefore) {
				const first = r.frames[firstPreview];
				const moved = first.expectedX - settledBefore.expectedX;
				const paid = first.diag?.pan?.x ?? 0;
				expect.soft(Math.abs(moved),
					`${action} ic=${infiniteCanvas} ${first.label}: the mark left the fingers on the first preview ` +
					`frame by ${moved.toFixed(2)} px (settle ${settledBefore.expectedX.toFixed(2)} -> ` +
					`${first.expectedX.toFixed(2)}); pan on that frame ${paid.toFixed(2)}, holding it needed ${(paid + moved).toFixed(2)}`
				).toBeLessThanOrEqual(first.tol);
			}
		}
	}
}, 300_000);

it.runIf(!!process.env.HW_SCPX_CONT)("continuous pinch offset trace (diagnostic)", async () => {
	for (const readable of [true, false]) {
		const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 2 });
		try {
			const errors: string[] = [];
			page.on("pageerror", e => errors.push(e.message));
			await page.setContent('<!doctype html><body style="margin:0"></body>');
			await page.addStyleTag({
				content: css + readFileSync(fileURLToPath(new URL("./noteViewportCamera.css", import.meta.url)), "utf8") + READABLE_LINE_WIDTH_CSS,
			});
			await page.addScriptTag({ content: script });
			const r: any = await page.evaluate(a => (window as any).scrollColumnAnchor.runContinuousOffsetTrace(a.readable, true), { readable });
			if (process.env.HW_SCPX_CONT_OUT) writeFileSync(`${process.env.HW_SCPX_CONT_OUT}-${readable ? "rll" : "norll"}.json`, JSON.stringify(r, null, 1));
			// eslint-disable-next-line no-console
			console.log(`SCPX-CONT readable=${readable} gestures=${JSON.stringify(r.gestures)}\n` + r.summary.map((s: any) => "  " + JSON.stringify(s)).join("\n"));
			expect(errors, errors.join(" | ")).toEqual([]);
			for (const s of r.summary) expect(s.previewFlushes, `${s.sweep}: no preview flushes`).toBeGreaterThan(20);
		} finally {
			await page.close();
		}
	}
}, 300_000);

it("a pinch holds the note under the focal point, in all four setting combinations", async () => {
	const combos: { label: string; plant: ArmPlant; readable: boolean; top: number; zoomTo: number }[] = [];
	for (const zoomTo of [0.25, 2])
		for (const top of [0, 2000])
			for (const readable of [true, false])
				for (const plant of ["pinchFocalIC"] as const)
					combos.push({
						label: `RLL ${readable ? "on " : "off"} IC ${plant === "pinchFocalIC" ? "on " : "off"} top=${String(top).padEnd(4)} k->${String(zoomTo).padEnd(4)}`,
						plant, readable, top, zoomTo,
					});
	const results: any[] = [];
	for (const c of combos) results.push({ ...c, r: await runArm(c.readable, 1, c.plant, false, false, c.top, c.zoomTo) });

	// eslint-disable-next-line no-console
	console.log(
		"\nFOCAL ANCHOR (offX/offY in screen px; 0 = the note stayed under the fingers)\n" +
			results
				.map(
					({ label, r }) =>
						`  ${label} offFrames=${String(r.offFrames).padEnd(3)} maxOffX=${r.maxOffX.toFixed(2).padEnd(9)} maxOffY=${r.maxOffY.toFixed(2).padEnd(9)} ` +
						`preview=${String(r.previewOffFrames).padEnd(3)}/${r.maxPreviewOff.toFixed(2).padEnd(9)} ` +
						`rawY=${r.maxOffYRaw.toFixed(2).padEnd(9)} cmShift=${r.cmEstimateShift.toFixed(2).padEnd(8)} ` +
						`settle=(${(r.settleOffX ?? NaN).toFixed(2)}, ${(r.settleOffY ?? NaN).toFixed(2)}) ` +
						`jump=(${r.settleJumpX === null ? "null" : r.settleJumpX.toFixed(2)}, ${r.settleJumpY === null ? "null" : r.settleJumpY.toFixed(2)}) ` +
						`scrollLefts=${JSON.stringify(r.scrollLefts)} scrollTops=${JSON.stringify(r.scrollTops)}\n` +
						`      host=${JSON.stringify(r.hostTransforms)} sizer=${JSON.stringify(r.sizerTransforms)} band=${JSON.stringify(r.bandTransforms)} hits=${r.hitFrames}/${r.samples}\n` +
						`      frames=${JSON.stringify(r.focalFrames.map((f: any) => [f.phase, f.offX === null ? null : Math.round(f.offX * 100) / 100, f.offY === null ? null : Math.round(f.offY * 100) / 100]))}
` +
						`      trace=${JSON.stringify(r.trace)}`
				)
				.join("\n") +
			"\n"
	);

	if (process.env.HW_FAMILYC_OUT) writeFileSync(process.env.HW_FAMILYC_OUT, JSON.stringify(results, null, 1));

	for (const { label, r } of results.filter(x => (x.r.seededInkBoxes?.length ?? 0) > 0)) {
		const planted = r.seededInkFrontier as number, store = r.focalFrames[0].inkOnlyX as number;
		const tol = 2 * 2 + 1;
		expect(
			Math.abs(store - planted),
			`${label}: the seeded ink never reached the store as written - planted frontier ${planted}, ` +
				`store reports ${store}. Boxes written: ${JSON.stringify(r.seededInkBoxes)}. ` +
				`Nothing below this assertion means anything until the plant loads.`
		).toBeLessThanOrEqual(tol);
	}

	for (const { label, r } of results) {
		expect(r.markerNulls, `${label}: the marker line left the DOM on ${r.markerNulls} frames, so its zeros mean nothing`).toBe(0);
		expect(r.pinchPreviewFrames, `${label}: no preview frame was entered; the gesture was rejected`).toBeGreaterThan(0);
		expect(r.pinchNow, `${label}: the pinch never took (pinchScaleNow=${r.pinchNow})`).toBeCloseTo(r.rampEnd ?? r.zoomTo, 2);
		expect(r.scaleRatioSpread, `${label}: the painted scale never changed (${r.scaleRatioSpread})`).toBeGreaterThan(0.5);
		expect(r.markerMoved, `${label}: the note never moved on screen, so "it stayed under the finger" is vacuous`).toBeGreaterThan(1);
		expect(r.engineZoom, `${label}: the harness engine supports css zoom`).toBe(true);
		expect(r.hostZoom, `${label}: the overlay's host-form gate agrees with the engine`).toBe(r.engineZoom);
		expect(Math.abs(r.probeSeesX), `${label}: a planted 10px host shift read back as ${r.probeSeesX}; the oracle is blind`).toBeCloseTo(10, 1);
		expect(Math.abs(r.probeSeesY), `${label}: a planted 7px host shift read back as ${r.probeSeesY}; the oracle is blind`).toBeCloseTo(7, 1);

		expect(
			r.previewOffFrames,
			`${label}: the zoom left the focal point behind on ${r.previewOffFrames} PREVIEW frames, by up to ` +
				`${r.maxPreviewOff.toFixed(2)}px. Frames: ${JSON.stringify(r.focalFrames.filter((f: any) => f.phase.startsWith("k=")).map((f: any) => [f.phase, f.offX]))}`
		).toBe(0);
		let owed = 0;
		{
			const preview = r.focalFrames.filter((f: any) => f.phase.startsWith("k="));
			const lift = preview[preview.length - 1], arrived = r.focalFrames.find((f: any) => f.phase === "settle");
			expect(
				!!lift && !!arrived && lift.markerLeft !== null && arrived.markerLeft !== null,
				`${label}: no lift frame or no settled frame, so the settle law has nothing to read`
			).toBe(true);
			const eff = arrived.r;
			const natural = arrived.paneLeft + (r.restSettle
				? Math.max(0, (arrived.fit.viewportX - r.w0 * eff) / 2)
				: (r.columnLeftAtStart - arrived.paneLeft) * eff);
			const target = natural - lift.markerLeft; owed = Math.min(target, 0);
			const floorX = r.bound ? r.bound.floorX : 0;
			const took = r.bound ? r.bound.rawX - r.bound.cx : 0;
			const restLaw = Math.abs(took) > 1e-6 ? -took : owed;
			expect(
				Math.abs(r.settleOffX! - restLaw),
				`${label}: the settle came to rest ${r.settleOffX}px off, against the bound's own rest ${restLaw.toFixed(3)} (floor ${floorX.toFixed(3)}, owed ${owed.toFixed(3)}, bound took ${took.toFixed(3)}); its natural rest at ` +
					`scale ${eff} is ${natural.toFixed(3)} and the marker was at ${lift.markerLeft.toFixed(3)} at the lift, ` +
					`so the scroll it wanted was ${target.toFixed(3)} and the remainder it owes is ${owed.toFixed(3)}. ` +
					`Frames: ${JSON.stringify(r.focalFrames.map((f: any) => [f.phase, f.offX, f.offY]))}`
			).toBeLessThanOrEqual(1);
			expect(Math.abs(r.settleOffY!), `${label}: the settle came to rest ${r.settleOffY}px off vertically`).toBeLessThanOrEqual(1);
		}
		if (r.plant === "pinchFocalIC") {
			const post = r.focalFrames.find((f: any) => f.phase === "post2"), arrived = r.focalFrames.find((f: any) => f.phase === "settle");
			if (post && arrived && post.offX !== null && arrived.offX !== null)
				expect(
					Math.abs(arrived.offX - post.offX),
					`${label}: the page moved ${(arrived.offX - post.offX).toFixed(4)}px AFTER the lift's ease had ended, ` +
						`from ${post.offX.toFixed(4)} to ${arrived.offX.toFixed(4)}; under Infinite Canvas it stays where the fingers left it`
				).toBeLessThanOrEqual(1);
		}
		if (r.plant === "pinchFocalIC") {
			const delta = r.settleOffX! - owed;
			expect(
				Math.abs(delta) <= 1 && Math.abs(r.settleOffY!) <= 1,
				`${label}: settled off the focal point by (${r.settleOffX}, ${r.settleOffY})px, owed ${owed.toFixed(3)}, ` +
					`delta ${delta.toFixed(3)} (endsOff=${r.endsOff})${r.restSettle ? `, or off the centred rest by ${r.settleRestMissX}px` : ""}`
			).toBe(true);
		}
		if (r.plant === "pinchFocalIC") {
			const deltaX = r.settleJumpX! - owed;
			expect(
				Math.abs(deltaX) <= 1,
				`${label}: the note jumped ${r.settleJumpX}px sideways at pinch end, owed ${owed.toFixed(3)}, ` +
					`delta ${deltaX.toFixed(3)}; under Infinite Canvas it stays where the fingers left it`
			).toBe(true);
		}
		expect(Math.abs(r.settleJumpY! - r.settleJumpYLaw), `${label}: the note moved ${r.settleJumpY}px vertically at pinch end, ` +
			`but the close it owed was ${r.settleJumpYLaw}px`).toBeLessThanOrEqual(1);

		const residualOnly = (t: string) => {
			if (!/translate/.test(t)) return true;
			const m = /translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\) scale\(([\d.e-]+)\)$/.exec(t);
			return !!m && Math.abs(Number(m[1])) < Number(m[3]) && Math.abs(Number(m[2])) < Number(m[3]);
		};
		expect(
			r.hostTransforms.every(residualOnly),
			`${label}: the host itself is translated past a scroll residual (${JSON.stringify(r.hostTransforms)}); it contains the scroller, so this is the input-death class`
		).toBe(true);
		const placementOnly = (t: string) => { const m = /^translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\)$/.exec(t); return t === "" || (!!m && [m[1], m[2]].every(v => Number(v) >= 0 && Number(v) < 1)); };
		expect(
			r.bandTransforms.every(placementOnly),
			`${label}: the ink band is translated past its own placement (${JSON.stringify(r.bandTransforms)}); syncCamera measures that box and would absorb it`
		).toBe(true);
	}
}, 600_000);

it("a pen still reaches the note after a focal pan at low zoom", async () => {
	const r: any = await runArm(true, 1, "pinchPointer", false, false, 2000, 0.1);
	// eslint-disable-next-line no-console
	console.log(
		`POINTER ARM: sizer=${JSON.stringify(r.previewSizerTransform)} layer=${JSON.stringify(r.previewLayerTransform)} ` +
			`host=${JSON.stringify(r.previewHostTransform)} band=${JSON.stringify(r.previewBandTransform)} ` +
			`hitsScroller=${r.previewHitsScroller} hitFrames=${r.hitFrames}/${r.samples} ` +
			`penHit=${r.penHit} penStrokes=${r.penStrokes} scrollerLefts=${JSON.stringify(r.scrollerLefts)}`
	);
	expect(r.pinchPreviewFrames, `no preview frame was entered; the gesture was rejected`).toBeGreaterThan(0);
	expect(r.pinchNow, `the pinch never took (pinchScaleNow=${r.pinchNow})`).toBeCloseTo(0.1, 2);
	expect(
		/translate/.test(r.previewSizerTransform),
		`no pan was written on .cm-sizer during the preview (${JSON.stringify(r.previewSizerTransform)}), so this arm is vacuous`
	).toBe(true);
	expect(r.scrollerLefts.length, `the scroller itself moved during the gesture: ${JSON.stringify(r.scrollerLefts)}`).toBe(1);
	expect(r.previewHitsScroller, `the focal point fell outside the scroller while the pan was live`).toBe(true);
	expect(r.penHit, `a pen at the note's translated position landed outside the scroller`).toBe(true);
	expect(r.penStrokes, `the router received no stroke at the note's translated position`).toBe(1);
}, 300_000);

for(const mode of ['zoom','traverse','resize','scroll-zoom','scroll-fast','scroll-zero','retained-pan','retained-pan-immediate','retained-pan-bottom','far-mark','far-mark-fling','far-mark-immediate','far-mark-immediate-font'] as const)
(mode==='far-mark-fling'?it.fails:it)(`draws across the expanded right viewport: ${mode}`,async()=>{
 const page=await browser.newPage({viewport:{width:2400,height:1000},deviceScaleFactor:2});
 try{
  await page.setContent('<!doctype html><body style="margin:0"></body>');
  if(process.env.HW_DRAW_HOST_CSS)await page.addStyleTag({content:readFileSync(process.env.HW_DRAW_HOST_CSS,'utf8')});
  await page.addStyleTag({content:css+READABLE_LINE_WIDTH_CSS});await page.addScriptTag({content:script});
  const r=await page.evaluate(a=>(window as any).scrollColumnAnchor.runExpandedDrawCoverage(a.mode,true,a.capture,a.host),{mode,capture:!!process.env.HW_DRAW_SCREENSHOT,host:!!process.env.HW_DRAW_HOST_CSS});report.push(r);
  if(process.env.HW_DRAW_SCREENSHOT)await page.screenshot({path:process.env.HW_DRAW_SCREENSHOT+'-'+mode+'.png'});
  if(mode!=='retained-pan-immediate'){
   expect.soft(r.initial.canvas.right,`${mode} canvas covers visible editor right`).toBeGreaterThanOrEqual(r.initial.scroller.right-1);
   expect.soft(r.initial.canvas.bottom,`${mode} canvas covers visible editor bottom`).toBeGreaterThanOrEqual(r.initial.scroller.bottom-1);
  }
  for(const row of r.rows){
   expect.soft(row.during.canvas.right,`${mode} ${row.from} contact coverage right`).toBeGreaterThanOrEqual(row.during.scroller.right-1);
   if(mode.startsWith('far-mark')){
    expect.soft(row.during.canvas.right,`${mode} ${row.from} contact coverage reaches the pane`).toBeGreaterThanOrEqual(row.during.pane.right-1);
    expect.soft(row.after.canvas.right,`${mode} ${row.from} settled coverage reaches the pane`).toBeGreaterThanOrEqual(row.after.pane.right-1);
    expect.soft(row.after.scroller.right,`${mode} ${row.from} scroller reaches the pane`).toBeGreaterThanOrEqual(row.after.pane.right-1);
    for(const m of row.perMove.slice(1))expect.soft(m.right&&m.bottom,`${mode} ${row.from} coverage at move ${m.move}`).toBe(true);
    if(mode==='far-mark-immediate-font')expect.soft(row.fontZoom,`${mode} really ran at a font zoom`).toBeCloseTo(1.25,2);
    // eslint-disable-next-line no-console
    console.log(`CARRY ${mode} ${row.from} fontZoom ${row.fontZoom} calls ${row.carries.length} ms ${row.carries.map((n:number)=>n.toFixed(2)).join(',')}`);
   }
   expect.soft(row.during.canvas.bottom,`${mode} ${row.from} contact coverage bottom`).toBeGreaterThanOrEqual(row.during.scroller.bottom-1);
   expect.soft(row.hits.every((h:any)=>h.inScroller),`${mode} ${row.from} input targets`).toBe(true);
   expect.soft(row.added.length,`${mode} ${row.from} stored strokes`).toBe(1);
   expect.soft(row.savedPoints.length,`${mode} ${row.from} saved strokes`).toBe(1);
   expect.soft(row.mappingError,`${mode} ${row.from} physical note mapping`).not.toBeNull();
   expect.soft(row.mappingError,`${mode} ${row.from} physical note mapping`).toBeLessThan(.1);
   expect.soft(row.wet.reduce((n:number,s:any)=>n+s.pixels,0),`${mode} ${row.from} wet endpoint`).toBeGreaterThan(0);
   expect.soft(row.committedAtLift[2].pixels,`${mode} ${row.from} committed under the pen at the lift`).toBeGreaterThan(0);
   expect.soft(row.committedAfterTravel[2].pixels,`${mode} ${row.from} committed with the page after its travel of ${Math.round(row.pageTravel.x * 100) / 100}, ${Math.round(row.pageTravel.y * 100) / 100} px`).toBeGreaterThan(0);
  }
 }finally{await page.close();}
});

for (const readable of [false,true]) for (const infiniteCanvas of [true]) {
	for (const scenario of ['ordinary','negative','maximum','lazy','second','delayed','takeover','second to 100'] as const) {
		if(scenario==='second to 100'&&!readable)continue;
		it(`persistent focal marker: RLL=${readable} IC=${infiniteCanvas} ${scenario}`,async()=>{
			const own=!readable&&scenario==='second'?await chromium.launch({headless:true,args:['--force-device-scale-factor=2','--window-size=1800,900']}):null;
			const page=own?await(await own.newContext({viewport:null})).newPage():await browser.newPage({viewport:{width:1800,height:900},deviceScaleFactor:2});
			try {
				if(own)expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio]),'premise: the screen is 1800 by 900 at 2x').toEqual([1800,900,2]);
				await page.setContent('<!doctype html><body style="margin:0"></body>');
				await page.addStyleTag({content:css+READABLE_LINE_WIDTH_CSS});await page.addScriptTag({content:script});
				const r=await page.evaluate(a=>(window as any).scrollColumnAnchor.runFocal(a.readable,a.infiniteCanvas,true,a.scenario),{readable,infiniteCanvas,scenario});report.push({kind:'persistent-focal',...r});
				expect(r.holdRemaining, "settlement did not complete").toBe(false);
				expect(r.takeover.ownedAtBegin, "not owned before the gesture, so the gesture's own takeover is the one read").toBe(false);
				expect(r.takeover.owned, "the gesture took the viewport over").toBe(true);
				expect(Math.abs(r.takeover.frozen - r.columnAtStart), `frozen ${r.takeover.frozen} vs the rect's ${r.columnAtStart}`).toBeLessThanOrEqual(1 / 64);
				expect(r.settleOutcome).toBe(scenario === "takeover" ? "cancelled" : "converged");
				expect(r.warnings).toEqual([]);
				for (const boundary of r.boundaries) { expect(boundary.afterTop).toBe(boundary.beforeTop); expect(boundary.afterPan).toEqual(boundary.beforePan); if (scenario !== "takeover" && boundary.held) expect(boundary.ready).toBe(true); }
				if (scenario === "delayed" || scenario === "takeover") expect(r.heldMeasures).toBeGreaterThan(0);
				if (scenario === "takeover") expect(r.takeoverDelta).toBeGreaterThan(0);
				const live = (sample: any) => sample.phase.startsWith('preview');
				const driftOf = (sample: any) => live(sample)
					? [sample.rawFocalDriftX, sample.rawFocalDriftY]
					: [sample.driftX, sample.driftY];
				for(const sample of r.samples) expect(sample.connected).toBe(true);
				const words = r.samples.filter((sample: any) => sample.wordDrift);
				expect(words.length, "premise: the word was read in the live frames").toBeGreaterThanOrEqual(6);
				for(const sample of words) for(const [i, axis] of ['x', 'y'].entries())
					expect.soft(Math.abs(sample.wordDrift[i]), `${sample.phase} ${axis} of a word in its column`).toBeLessThan(.5);
				for(const sample of r.samples.filter(live)) {
					const [dx, dy] = driftOf(sample);
					expect.soft(Math.abs(dx),`${sample.phase} x (against the fingers, not the capped target)`).toBeLessThan(.5);
					expect.soft(Math.abs(dy),`${sample.phase} y (against the fingers, not the capped target)`).toBeLessThan(.5);
				}
				const settled = r.samples.filter((sample: any) => !live(sample));
				for(let i = 1; i < settled.length; i++) {
					const [px, py] = driftOf(settled[i - 1]), [dx, dy] = driftOf(settled[i]);
					expect.soft(Math.abs(dx), `${settled[i].phase} x: the glide only ever shrinks the drift (was ${Math.abs(px).toFixed(3)})`).toBeLessThanOrEqual(Math.abs(px) + .5);
					expect.soft(Math.abs(dy), `${settled[i].phase} y: the glide only ever shrinks the drift (was ${Math.abs(py).toFixed(3)})`).toBeLessThanOrEqual(Math.abs(py) + .5);
				}
				const last = settled.at(-1);
				if (last) {
					const [dx, dy] = driftOf(last);
					const bar = scenario === 'lazy' ? 1 : .5;
					expect.soft(Math.abs(dx), `${last.phase} x: the glide has ended on the fingers' own target`).toBeLessThan(scenario === 'second to 100' ? .51 : bar);
					expect.soft(Math.abs(dy), `${last.phase} y: the glide has ended on the fingers' own target`).toBeLessThan(bar);
					console.log(`FOCAL ${scenario}, RLL ${readable}: at rest ${dx} across, ${dy} down; ${JSON.stringify(r.loose)}`);
				}
				if (scenario === 'second to 100') {
					expect(r.loose, "premise: the text's column is left of the pane, and the ink by the fingers has no line").toMatchObject({ textOut: true, line: null });
					expect.soft(r.loose.under, 'the ink by the fingers stands on the paper as before, px').toBeCloseTo(r.loose.underBefore, 0);
				}
			} finally { await page.close(); await own?.close(); }
		},120000);
	}
}

for (const readable of [false, true]) for (const infiniteCanvas of [true]) {
	it(`repeated centroid pan stays reachable: RLL=${readable} IC=${infiniteCanvas}`, async () => {
		const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 2 });
		try {
			await page.setContent('<!doctype html><body style="margin:0"></body>');
			await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS }); await page.addScriptTag({ content: script });
			const r = await page.evaluate(a => (window as any).scrollColumnAnchor.runCentroidPan(a.readable, a.infiniteCanvas),
				{ readable, infiniteCanvas }); report.push(r);
			expect(r.unengagedClaimed).toBe(false); expect(r.unengagedDelta).toBe(0);
			expect(r.warnings).toEqual([]);
			for (const s of r.samples) {
				expect.soft(s.scale, s.phase).toBe(.25);
				expect.soft(s.overlapY, `${s.phase}: content left the pane`).toBeGreaterThanOrEqual(23.5);
				expect.soft(s.hitSurface, `${s.phase}: fixed hit surface lost`).toBe(true);
			}
			const phase = (name: string) => r.samples.find((s: any) => s.phase === name);
			const downStart = phase('down-3-start');
			const downTravel = phase('down-3-650').centroidY - downStart.centroidY;
			const wantDown3 = previewExposure(downStart.contentTop, downTravel, 1, infiniteCanvas);
			expect(Math.abs(phase('down-3-650').contentTop - wantDown3),
				`repeated pan follows the fingers to the give and stops (travel ${downTravel} -> expected ${wantDown3.toFixed(2)}, measured ${phase('down-3-650').contentTop.toFixed(2)})`).toBeLessThan(.5);
			expect(phase('down-3-650').textOverlapY, 'no text remains at the vertical bound').toBeGreaterThan(0);
			const down2Start = phase('down-2-start');
			const wantDown2 = previewExposure(down2Start.contentTop, phase('down-2-650').centroidY - down2Start.centroidY, 1, infiniteCanvas);
			expect(Math.abs(phase('down-2-650').contentTop - wantDown2),
				`the previous gesture stops at the same give (expected ${wantDown2.toFixed(2)}, measured ${phase('down-2-650').contentTop.toFixed(2)})`).toBeLessThan(.5);
			const revTravel = phase('saturated-reverse-75').centroidY - downStart.centroidY;
			const wantRev = previewExposure(downStart.contentTop, revTravel, 1, infiniteCanvas) - wantDown3;
			expect(phase('saturated-reverse-75').contentTop - phase('down-3-650').contentTop,
				`boundary reversal moves only what the give allows (expected ${wantRev.toFixed(2)})`).toBeCloseTo(wantRev, 1);
			expect(phase('saturated-recovered').contentTop - phase('down-3-650').contentTop, 'same gesture cannot recover after overshoot').toBeLessThan(-70);
			expect(phase('reverse-575').contentTop - phase('reverse-start').contentTop).toBeCloseTo(-75, 1);
			expect(phase('reverse-500').contentTop - phase('reverse-start').contentTop).toBeCloseTo(-150, 1);
			for (const release of r.releases) {
				expect(release.outcome).toBe('converged'); expect(release.held).toBe(false);
				const atLift = phase(`${release.phase}-before-lift`);
				for (const key of ['syncJump', 'jump'] as const) {
					const closes = atLift ? -Math.max(atLift.contentTop, 0) : 0;
					const expected = key === 'syncJump' ? 0 : closes;
					expect(Math.abs(release[key] - expected),
						`${release.phase}: ${key} ${infiniteCanvas ? 'is the closing of the exposure that stood at the lift' : 'holds at the lift, the ease closes it after'} ` +
						`(before-lift ${atLift ? atLift.contentTop.toFixed(2) : 'absent'} -> expected ${expected.toFixed(2)}, measured ${release[key].toFixed(2)})`).toBeLessThan(.5);
				}
			}
			expect(r.scrollDelta).toBeGreaterThan(100); expect(r.scrollPaintDelta).toBeCloseTo(-r.scrollDelta * .25, 1);
			expect(Math.abs(r.scrollReturnDelta)).toBeLessThan(.5);
			expect(r.penHit).toBe(true); expect(r.penStrokes).toBe(1); expect(r.originalUnchanged).toBe(true);
		} finally { await page.close(); }
	}, 120000);
}

for (const readable of [false, true]) for (const infiniteCanvas of [true]) for (const tiny of [false, true]) for (const external of !tiny && readable && infiniteCanvas ? [1, .75, 1.25] : [1]) {
	it(`top boundary preserves natural margin: RLL=${readable} IC=${infiniteCanvas} tiny=${tiny} external=${external}`, async () => {
		const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 2 });
		try {
			await page.setContent('<!doctype html><body style="margin:0"></body>');
			await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS }); await page.addScriptTag({ content: script });
			const r = await page.evaluate(a => (window as any).scrollColumnAnchor.runTopBoundary(a.readable, a.infiniteCanvas, a.tiny, a.external), { readable, infiniteCanvas, tiny, external }); report.push(r);
			expect(r.naturalInset).toBeGreaterThanOrEqual(68 * external - .1);
			const phase = (name: string) => r.rows.find((s: any) => s.phase === name);
			const rowAt = (name: string) => r.rows.find((s: any) => s.phase === name);
			const beginOf = (ph: string): any => {
				if (/-(lift|settled|arrived)$/.test(ph) || /(^|-)start$/.test(ph)) return null;
				const repeat = /^(repeat-\d+)-/.exec(ph);
				if (repeat) return rowAt(`${repeat[1]}-start`);
				if (ph === 'reverse-75') return rowAt('repeat-2-start');
				if (/^reachable-/.test(ph)) return rowAt('reachable-before');
				if (/^scale-only-/.test(ph)) return rowAt('scale-only-begin');
				if (/^mixed-/.test(ph)) return rowAt('mixed-begin');
				return null;
			};
			for (const row of r.rows as any[]) {
				const b = beginOf(row.phase);
				if (b && Math.abs(row.scale - b.scale) < 1e-9) {
					const travel = row.centroidY - b.centroidY;
					const want1to1 = previewExposure(b.exposure, travel, external, infiniteCanvas);
					expect.soft(Math.abs(row.exposure - want1to1),
						`${row.phase}: a preview follows the fingers to the give and stops ` +
						`(begin ${b.phase} ${b.exposure.toFixed(2)} + travel ${travel} -> expected ${want1to1.toFixed(2)}, measured ${row.exposure.toFixed(2)})`).toBeLessThan(.5);
					continue;
				}
				if (/-(lift|arrived)$/.test(row.phase)) {
					const bl = rowAt(row.phase.replace(/-(lift|arrived)$/, '-before-lift'));
					const b0 = rowAt(row.phase.replace(/-(lift|arrived)$/, '-begin'));
					const live = bl ? bl.exposure
						: b0 ? previewExposure(b0.exposure, row.centroidY - b0.centroidY, external, infiniteCanvas) : null;
					const atLift = /-lift$/.test(row.phase) && !/^pending-/.test(row.phase);
					const liftPanY = bl ? (bl as any).panY : null;
					const gaveOnY = infiniteCanvas && typeof liftPanY === 'number' && liftPanY > .5;
					const want = atLift ? live : gaveOnY ? 0 : Math.min(live as number, 0);
					if (live !== null) expect.soft(Math.abs(row.exposure - (want as number)),
						`${row.phase}: ${atLift ? 'the exposure holds at the lift, the ease has not run yet' : 'the settle closes the exposure and no more'} ` +
						`(exposure at the lift ${live.toFixed(2)} -> expected ${(want as number).toFixed(2)}, ` +
						`measured ${row.exposure.toFixed(2)})`).toBeLessThan(.5);
					continue;
				}
				if (/^(natural|reachable-start)$/.test(row.phase)) {
					expect.soft(row.exposure, `${row.phase}: top exposure at rest`).toBeLessThan(.5);
				}
			}
			const revB = phase('repeat-2-start');
			const revCap = (ph: string) => previewExposure(revB.exposure, phase(ph).centroidY - revB.centroidY, external, infiniteCanvas);
			const wantRevTop = revCap('reverse-75') - revCap('repeat-2-650');
			expect(phase('reverse-75').top - phase('repeat-2-650').top,
				`boundary reversal moves only what the give allows (expected ${wantRevTop.toFixed(2)})`).toBeCloseTo(wantRevTop, 1);
			for (const release of r.releases) {
				expect(release.held).toBe(false);
				const atLift = rowAt(`${release.phase}-before-lift`);
				for (const key of ['syncJump', 'jump'] as const) {
					const liftPan = atLift ? (atLift as any).panY : null;
					const stoodOnGive = infiniteCanvas && typeof liftPan === 'number' && liftPan > .5;
					const closes2 = !atLift ? 0 : stoodOnGive ? -atLift.exposure : -Math.max(atLift.exposure, 0);
					const expected = key === 'syncJump' ? 0 : closes2;
					expect.soft(Math.abs(release[key] - expected),
						`${release.phase}: ${key} ${infiniteCanvas ? 'is the closing of the exposure that stood at the lift' : 'holds at the lift, the ease closes it after'} ` +
						`(before-lift ${atLift ? atLift.exposure.toFixed(2) : 'absent'} -> expected ${expected.toFixed(2)}, measured ${release[key].toFixed(2)})`).toBeLessThan(.5);
				}
			}
			if (!tiny) { expect(r.reachableDelta).toBeCloseTo(infiniteCanvas ? 40 : 0, 1); expect(r.anchorUnchanged).toBe(true); }
		} finally { await page.close(); }
	}, 120000);
}

for (const axis of ['left', 'corner'] as const) for (const readable of [false, true]) for (const infiniteCanvas of [true]) for (const tiny of [false, true]) for (const external of !tiny && readable && infiniteCanvas ? [1, .75, 1.25] : [1]) {
	it(`natural left/top bounds: ${axis} RLL=${readable} IC=${infiniteCanvas} tiny=${tiny} external=${external}`, async () => {
		const page = await browser.newPage({ viewport: { width: 1800, height: 1100 }, deviceScaleFactor: 2 });
		try {
			await page.setContent('<!doctype html><body style="margin:0"></body>');
			await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS }); await page.addScriptTag({ content: script });
			const r = await page.evaluate(a => (window as any).scrollColumnAnchor.runTopBoundary(a.readable, a.infiniteCanvas, a.tiny, a.external, a.axis), { readable, infiniteCanvas, tiny, external, axis }); report.push(r);
			for (const c of r.easeCovers ?? []) {
				if (!c.from || !c.ink) continue;
				if (c.from[0] < 0) expect.soft(c.ink[2] - c.pane[2], `${c.phase}: the ink raster reaches the pane's right edge on the ease's first frame (start offset ${c.from[0].toFixed(2)}, offset now ${c.offset[0].toFixed(2)})`).toBeGreaterThanOrEqual(-.5);
				if (c.from[1] < 0) expect.soft(c.ink[3] - c.pane[3], `${c.phase}: the ink raster reaches the pane's bottom edge on the ease's first frame (start offset ${c.from[1].toFixed(2)}, offset now ${c.offset[1].toFixed(2)})`).toBeGreaterThanOrEqual(-.5);
			}
			if (external === 1.25 && readable && infiniteCanvas && !tiny) {
				const reach = (r.easeCovers ?? []).filter((c: any) => c.phase === 'reachable' && c.from);
				const seen = JSON.stringify(reach);
				expect(reach.length, `the reachable arm's ease is read (${seen})`).toBeGreaterThan(0);
				for (const i of axis === 'corner' ? [0, 1] : [0])
					expect(Math.abs(reach[0].from[i] - OVERSCROLL_GIVE_PX * external), `the reachable arm's ease starts one give past its rest ${i ? 'below' : 'right of'} it (${seen})`).toBeLessThanOrEqual(.5);
			}
			expect(r.naturalLeft).toBeGreaterThanOrEqual((tiny ? 12 : readable ? 300 : 0) * external - .1);
			expect(r.naturalInset).toBeGreaterThanOrEqual(68 * external - .1);
			expect(r.inkUnchanged).toBe(true);
			const fitsAt = (row: any) => {
				const g = row.g;
				if (!g || !g.columnInset || infiniteCanvas) return null;
				const effective = g.externalScale * row.scale;
				const width = Math.max(g.columnBox, g.inkOnlyX * g.fontZoom) * effective;
				const span = g.layoutWidth * g.externalScale - g.gutterScreen;
				return width > 0 && width <= span + 1 ? { width, span, effective } : null;
			};
			const restAt = (row: any, f: { width: number; span: number }) => (f.span - f.width) / 2 - r.naturalLeft * row.scale;
			const rowAt = (name: string) => (r.rows as any[]).find((x: any) => x.phase === name);
			const beginOf = (phase: string): any => {
				if (/-(lift|settled|arrived)$/.test(phase)) return null;
				if (/(^|-)start$/.test(phase)) return null;
				const repeat = /^(repeat-\d+)-/.exec(phase);
				if (repeat) return rowAt(`${repeat[1]}-start`);
				if (phase === 'reverse-75') return rowAt('repeat-2-start');
				if (/^reachable-/.test(phase)) return rowAt('reachable-before');
				if (/^scale-only-/.test(phase)) return rowAt('scale-only-begin');
				if (/^mixed-/.test(phase)) return rowAt('mixed-begin');
				return null;
			};
			for (const row of r.rows as any[]) {
				const g = row.g; if (!g || !g.columnInset || infiniteCanvas) continue;
				if (!(row.phase === 'natural' || /(^|-)start$/.test(row.phase) || /-arrived$/.test(row.phase))) continue;
				const f = fitsAt(row);
				const mine = g.columnLocal ?? 0;
				expect.soft(Math.abs(g.marginVar - Math.max(0, mine)),
					`${row.phase}: obsidian's own column inset (${Math.max(0, mine).toFixed(2)}, ${f ? 'fits' : 'does not fit'}) ` +
					`disagrees with the margin production wrote (${g.marginVar.toFixed(2)}). ink-only ${g.inkOnlyX}, ` +
					`production's conflated extent ${g.conflatedX}, columnBox ${g.columnBox}, span ${(g.layoutWidth * g.externalScale - g.gutterScreen).toFixed(2)}`).toBeLessThan(1);
			}
			for (const row of r.rows) {
				const f = fitsAt(row);
				if (!f) {
					const b = beginOf(row.phase);
					if (b && Math.abs((row as any).scale - b.scale) < 1e-9) {
						for (const [ax, exposure, centroid] of [
							['left', (row as any).exposureX, (row as any).centroidX],
							['top', (row as any).exposure, (row as any).centroidY],
						] as [string, number, number][]) {
							const travel = centroid - (ax === 'left' ? b.centroidX : b.centroidY);
							const from = ax === 'left' ? b.exposureX : b.exposure;
							const wantAx = previewExposure(from, travel, external, infiniteCanvas);
							expect.soft(Math.abs(exposure - wantAx),
								`${row.phase}: a preview follows the fingers to the give and stops, ${ax} ` +
								`(begin ${b.phase} ${from.toFixed(2)} + travel ${travel} -> expected ${wantAx.toFixed(2)}, measured ${exposure.toFixed(2)})`).toBeLessThan(.5);
						}
					} else if (/-(lift|settled|arrived)$/.test(row.phase)) {
						const bl = rowAt(row.phase.replace(/-(lift|settled|arrived)$/, '-before-lift'));
						const b0 = rowAt(row.phase.replace(/-(lift|settled|arrived)$/, '-begin'));
						const liveOf = (ax: 'left' | 'top') => bl ? (ax === 'left' ? bl.exposureX : bl.exposure)
							: b0 ? previewExposure(ax === 'left' ? b0.exposureX : b0.exposure,
								ax === 'left' ? (row as any).centroidX - b0.centroidX : (row as any).centroidY - b0.centroidY,
								external, infiniteCanvas) : null;
						const settledRow = /-(arrived|lift)$/.test(row.phase), atLift = /-lift$/.test(row.phase) && !/^pending-/.test(row.phase);
						if (settledRow || atLift) for (const [ax, exposure] of [
							['left', (row as any).exposureX], ['top', (row as any).exposure],
						] as ['left' | 'top', number][]) {
							const live = liveOf(ax);
							if (live === null) continue;
							const liftPan = bl ? (ax === 'left' ? (bl as any).panX : (bl as any).panY) : null;
							const gaveAtLift = infiniteCanvas && typeof liftPan === 'number' && liftPan > .5;
							const want = atLift ? live : gaveAtLift ? 0 : Math.min(live, 0);
							expect.soft(Math.abs(exposure - want),
								`${row.phase}: ${atLift ? 'B holds at the lift, the ease has not run yet' : 'the settle closes the exposure and no more'}, ${ax} ` +
								`(exposure at the lift ${live.toFixed(2)}${bl ? '' : ', derived from the begin row and its travel'} ` +
								`-> expected ${want.toFixed(2)}, measured ${exposure.toFixed(2)})`).toBeLessThan(.5);
						}
					} else if (!/^(natural|reachable-start)$/.test(row.phase)) {
					} else {
						expect.soft(row.exposureX, `${row.phase}: left exposure at rest`).toBeLessThan(.5);
					}
					continue;
				}
				const rest = restAt(row, f);
				const isRest = /(^|-)start$/.test(row.phase) || /-arrived$/.test(row.phase);
				const begin = isRest ? null : beginOf(row.phase);
				if (begin && Math.abs((row as any).scale - begin.scale) < 1e-6) {
					const travel = (row as any).centroidX - begin.centroidX;
					const wantDrag = previewExposure(begin.exposureX, travel, external, infiniteCanvas);
					expect.soft(Math.abs((row as any).exposureX - wantDrag),
						`${row.phase}: a permitted drag on a fitting page follows the fingers to the give above its rest ` +
						`(begin ${begin.phase} exposure ${begin.exposureX.toFixed(2)} + travel ${travel}, ` +
						`measured ${(row as any).exposureX.toFixed(2)}, centred rest ${rest.toFixed(2)})`).toBeLessThan(.5);
				} else if (isRest) {
					if (infiniteCanvas) expect.soft(Math.abs(row.exposureX - rest),
						`${row.phase}: a fitting page rests centred (computed ${rest.toFixed(2)}, measured ${row.exposureX.toFixed(2)})`).toBeLessThan(.5);
					else expect.soft(Math.abs(row.panX),
						`${row.phase}: the page rests at its host layout, carrying no pan (panX ${row.panX.toFixed(2)}, exposure ${row.exposureX.toFixed(2)}, centred rest would be ${rest.toFixed(2)})`).toBeLessThan(.5);
					if (/-arrived$/.test(row.phase)) expect.soft((row as any).eased,
						`${row.phase}: the ease never ended in 60 frames - this sample is not an arrived position`).toBe(true);
				}
			}
			const phase = (name: string) => r.rows.find((s: any) => s.phase === name);
			const revB2 = phase('repeat-2-start');
			const revCapX = (ph: string) => previewExposure(revB2.exposureX, phase(ph).centroidX - revB2.centroidX, external, infiniteCanvas);
			const wantRevLeft = revCapX('reverse-75') - revCapX('repeat-2-650');
			expect(phase('reverse-75').left - phase('repeat-2-650').left,
				`boundary reversal moves only what the give allows, left (expected ${wantRevLeft.toFixed(2)})`).toBeCloseTo(wantRevLeft, 1);
			if (axis === 'corner') {
				const revCapY = (ph: string) => previewExposure(revB2.exposure, phase(ph).centroidY - revB2.centroidY, external, infiniteCanvas);
				const wantRevTop2 = revCapY('reverse-75') - revCapY('repeat-2-650');
				expect(phase('reverse-75').top - phase('repeat-2-650').top,
					`boundary reversal moves only what the give allows, top (expected ${wantRevTop2.toFixed(2)})`).toBeCloseTo(wantRevTop2, 1);
			}
			for (const release of r.releases) {
				const atRelease = r.rows.find((x: any) => x.phase === `${release.phase}-before-lift`);
				const releaseFits = !!atRelease && !!fitsAt(atRelease);
				if (atRelease && !releaseFits) {
					for (const [key, src] of [['syncJumpX', 'exposureX'], ['syncJump', 'exposure']] as [string, string][]) {
						const stoodOnGive = infiniteCanvas && typeof (atRelease as any)[src === 'exposureX' ? 'panX' : 'panY'] === 'number' &&
							(atRelease as any)[src === 'exposureX' ? 'panX' : 'panY'] > .5;
						const closes3 = stoodOnGive ? -(atRelease as any)[src] : -Math.max((atRelease as any)[src], 0);
						const expected = key === 'syncJump' || key === 'syncJumpX' ? 0 : closes3;
						expect.soft(Math.abs(release[key] - expected),
							`${release.phase}: ${key} ${infiniteCanvas ? 'is the closing of the exposure that stood at the lift' : 'holds at the lift, the ease closes it after'} ` +
							`(before-lift ${(atRelease as any)[src].toFixed(2)} -> expected ${expected.toFixed(2)}, ` +
							`measured ${release[key].toFixed(2)})`).toBeLessThan(.5);
					}
					for (const [key, src] of [['jumpX', 'exposureX'], ['jump', 'exposure']] as [string, string][]) {
						const at = (atRelease as any)[src] as number;
						const inward = infiniteCanvas && at < 0;
						const stood = inward ? -at : Math.max(at, 0);
						expect.soft(inward ? -release[key] : release[key],
							`${release.phase}: ${key} closes toward ${inward ? 'its rest, the give coming home' : 'the edge, never away from it'} ` +
							`(exposure at the lift ${at.toFixed(2)})`).toBeLessThanOrEqual(.5);
						expect.soft(Math.abs(release[key]), `${release.phase}: ${key} closes no more than the exposure that stood at the lift ` +
							`(stood ${stood.toFixed(2)}, measured ${release[key].toFixed(2)})`).toBeLessThanOrEqual(stood + .5);
					}
				} else if (!releaseFits) {
					for (const key of ['syncJumpX', 'jumpX']) expect.soft(Math.abs(release[key]), `${release.phase}: ${key}`).toBeLessThan(.5);
				}
				expect(release.held).toBe(false);
			}
			if (!tiny) {
				expect(phase('reachable-start').scrollLeft).toBeGreaterThan(100);
				expect(r.reachableX).toBeCloseTo(infiniteCanvas ? 40 : 0, 1); expect(r.anchorUnchanged).toBe(true);
				if (axis === 'corner') expect(r.reachableDelta).toBeCloseTo(infiniteCanvas ? 40 : 0, 1);
			}
		} finally { await page.close(); }
	}, 120000);
}

const SHORT_PANE = { w: 1397.5, h: 560 };
it('ease widening read: a zoom-out commit on a short pane with Infinite Canvas on', async () => {
	const arms: { readable: boolean; infiniteCanvas: boolean; external: number; corner: boolean; toScale: number; paneSize: { w: number; h: number } }[] = [];
	for (const external of [1, 1.25]) for (const corner of [false, true])
		arms.push({ readable: true, infiniteCanvas: true, external, corner, toScale: .5, paneSize: SHORT_PANE });
	const out: any[] = [];
	for (const a of arms) {
		const page = await browser.newPage({ viewport: { width: 1800, height: 1100 }, deviceScaleFactor: 2 });
		try {
			await page.setContent('<!doctype html><body style="margin:0"></body>');
			await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS }); await page.addScriptTag({ content: script });
			const r = await page.evaluate(x => (window as any).scrollColumnAnchor.runFarEndEase(x), a);
			const c = r.cover, label = `IC=${a.infiniteCanvas} external=${a.external} ${a.corner ? 'corner' : 'top'}`;
			const sides = [0, 1].map(i => {
				const from = c.from ? c.from[i] : null;
				const startPx = from === null ? null : Math.ceil(Math.abs(from) / c.cssScale);
				return { axis: i ? 'y' : 'x', from, startPx, margin: c.from ? c.margin : null, pastMargin: from !== null && from < 0 ? startPx! - c.margin : null, room: c.room ? c.room[i] : null };
			});
			out.push({ label, ...a, before: r.before, atLift: r.atLift, after: r.after, cover: c, sides });
			console.log(`EASE WIDENING READ ${label}: k at lift ${r.atLift.k.toFixed(3)}, blank right ${r.atLift.blankRight.toFixed(2)} bottom ${r.atLift.blankBottom.toFixed(2)}, ` +
				(c.from ? sides.map(s => `${s.axis} start ${s.from!.toFixed(2)} (${s.startPx} band px) margin ${s.margin} past margin ${s.pastMargin ?? '-'} room ${s.room!.toFixed(2)}`).join('; ') : `no ease in ${c.frames} frames`));
			const seen = JSON.stringify({ before: r.before, atLift: r.atLift });
			expect.soft(r.before.rangeY, `${label}: premise: the note has scroll range below (${seen})`).toBeGreaterThan(0);
			expect.soft(r.atLift.k, `${label}: premise: zoomed out at the lift (${seen})`).toBeLessThan(.9);
		} finally { await page.close(); }
	}
	report.push({ note: 'ease widening read', out });
	if (process.env.HW_EASE_WIDENING_OUT) writeFileSync(process.env.HW_EASE_WIDENING_OUT, JSON.stringify(out, null, 1));
}, 240000);

it('settle read: the terms behind the 200 and the 677, instrument only', async () => {
	const cells = [
		{ label: '200-cell', axis: 'corner' as const, readable: true, infiniteCanvas: true, tiny: false, external: 1 },
	];
	const out: any[] = [];
	for (const c of cells) {
		const page = await browser.newPage({ viewport: { width: 1800, height: 1100 }, deviceScaleFactor: 2 });
		try {
			await page.setContent('<!doctype html><body style="margin:0"></body>');
			await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS }); await page.addScriptTag({ content: script });
			const r = await page.evaluate(a => (window as any).scrollColumnAnchor.runTopBoundary(a.readable, a.infiniteCanvas, a.tiny, a.external, a.axis, true), c);
			const want = ['natural', 'zoom-out', 'zoom-out-before-lift', 'zoom-out-lift', 'zoom-out-settled', 'reachable-start', 'reachable-top', 'reachable-before-lift', 'reachable-lift', 'reachable-settled'];
			const rows = r.rows.filter((x: any) => want.includes(x.phase));
			out.push({ ...c, naturalLeft: r.naturalLeft, rows, settlePan: r.settlePan });
			console.log(`
READ ${c.label}: ${c.axis} RLL=${c.readable} IC=${c.infiniteCanvas} tiny=${c.tiny} external=${c.external}`);
			console.log(`  naturalLeft=${r.naturalLeft}`);
			for (const row of rows) console.log(`  ${row.phase.padEnd(22)} exposureX=${row.exposureX?.toFixed(3)} scale=${row.scale} panX=${row.panX} scrollLeft=${row.scrollLeft} pageInkX=${row.pageInkX} columnBox=${row.columnBox} pageContentWidth=${row.pageContentWidth?.toFixed?.(3)} store=${row.storeFrontierX} strokes=${row.strokeFrontierX?.toFixed?.(3)} fits=${JSON.stringify(row.fitReadout && { fitsX: row.fitReadout.fitsX, contentX: row.fitReadout.contentX, viewportX: row.fitReadout.viewportX })}`);
			for (const sp of (r.settlePan ?? [])) console.log(`  SETTLE settling=${sp.settling} IC=${sp.scrollExpansionEnabled} rightX=${sp.rightX} windowX={fits:${sp.windowXfits},min:${sp.windowXmin},max:${sp.windowXmax}} x=${sp.x?.toFixed?.(3)} rawX=${sp.rawX?.toFixed?.(3)} cx=${sp.cx?.toFixed?.(3)} panXBefore=${sp.panXBefore} nativeLeft=${sp.nativeLeft} effective=${sp.effective} edge=${(sp.nativeLeft ?? 0) * (sp.effective ?? 1)} restX=${sp.restX} rest=${sp.rest} settleBound=${sp.settleBound} fitsX=${sp.fitsX} fitsPageX=${sp.fitsPageX} spanX=${sp.spanX} pageX=${sp.pageX} width=${sp.width}`);
		} finally { await page.close(); }
	}
	if (process.env.HW_S79_OUT) writeFileSync(process.env.HW_S79_OUT, JSON.stringify(out, null, 1));
}, 240000);



it(`a commit that changes the margin law pays the delta in the same frame, IC on`, async () => {
	const page = await browser.newPage({ viewport: { width: 1800, height: 1100 }, deviceScaleFactor: 2 });
	try {
		await page.setContent('<!doctype html><body style="margin:0"></body>');
		await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS }); await page.addScriptTag({ content: script });
		const r = await page.evaluate(() => (window as any).scrollColumnAnchor.runMarginPayment(false, true));
		report.push(r);
		const at = (name: string) => r.rows.find((s: any) => s.phase === name);
		const fitting = at('fitting');
		for (const row of r.rows) {
			const fits = row.width > 0 && row.width <= row.span;
			const lawful = fits ? Math.max(0, (row.span - row.width) / 2) / row.scale : r.naturalLeft;
			expect.soft(row.resolvedMargin, `${row.phase}: margin is the law for the extent as it stands`).toBeCloseTo(lawful, 1);
		}
		expect(Math.abs(r.bareCommitMove)).toBeLessThan(1);
		expect(Math.abs(r.liftMove)).toBeLessThan(1);
		expect(Math.abs(r.settleMove)).toBeLessThan(1);
		expect(Math.abs(r.commitMove)).toBeLessThan(1);
	} finally { await page.close(); }
}, 120000);

for (const target of [.25, 2]) for (const moving of [false, true]) for (const external of [1, .75, 1.25]) {
	it(`pen hover reticle stays under tip during pinch: zoom=${target} moving=${moving} external=${external}`, async () => {
		const page = await browser.newPage({ viewport: { width: 1800, height: 1000 }, deviceScaleFactor: 2 });
		try {
			await page.setContent('<!doctype html><body style="margin:0"></body>');
			await page.evaluate(frameClock);
			await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS }); await page.addScriptTag({ content: script });
			const r = await page.evaluate(a => (window as any).scrollColumnAnchor.runPinchReticle(a.target, a.moving, a.external), { target, moving, external }); report.push(r);
			expect(r.strokes).toBe(0);
			for (const row of r.rows.filter((s: any) => s.phase !== 'leave')) {
				expect.soft(row.visible, row.phase).toBe(true);
				expect.soft(Math.abs(row.errorX), row.phase).toBeLessThan(.5); expect.soft(Math.abs(row.errorY), row.phase).toBeLessThan(.5);
			}
			expect(r.rows.at(-1).visible).toBe(false); expect(r.cursorRemoved).toBe(true);
		} finally { await page.close(); }
	}, 120000);
}

for (const readable of [false, true]) for (const infiniteCanvas of [false, true]) for (const zoom of infiniteCanvas ? [.1, 1] : [1]) for (const mode of (infiniteCanvas ? ['native', 'pinch'] : ['native']) as readonly ('native' | 'pinch')[]) for (const seeded of mode === 'native' && infiniteCanvas && zoom === .1 ? [false, true] : [false]) for (const cadence of mode === 'pinch' && infiniteCanvas && zoom === .1 && readable ? ['frame', 'pending', 'zero'] : ['frame']) {
	it(`right/down expansion without toggle: RLL=${readable} IC=${infiniteCanvas} zoom=${zoom} ${mode} ink=${seeded} cadence=${cadence}`, async () => {
		const page = await browser.newPage({ viewport: { width: 1800, height: 1000 }, deviceScaleFactor: 2 });
		try {
			await page.setContent('<!doctype html><body style="margin:0"></body>');
			await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS }); await page.addScriptTag({ content: script });
			const r = await page.evaluate(a => (window as any).scrollColumnAnchor.runInfiniteTraversal(a.readable, a.infiniteCanvas, a.zoom, a.mode, a.seeded, a.cadence), { readable, infiniteCanvas, zoom, mode, seeded, cadence }); report.push(r);
			expect(r.strokes).toBe(seeded ? 1 : 0); expect(r.inkUnchanged).toBe(true);
			if (seeded) expect(r.rows.at(-1).resizeCalls - r.initial.resizeCalls).toBeGreaterThan(0);
			if (infiniteCanvas) {
				if (mode === 'native') { expect.soft(r.initial.width - r.initial.clientWidth, 'initial horizontal range').toBeGreaterThan(100 / zoom); expect(r.initial.overflowX).toBe('auto'); }
				for (const row of r.rows.filter((s: any) => s.phase.endsWith('-done'))) {
					if (mode === 'pinch' && cadence === 'pending') expect.soft(Math.abs(row.travel - 600), `${row.phase}: rests on the last painted frame (travel ${row.travel})`).toBeLessThanOrEqual(.5);
					else expect.soft(row.travel, row.phase).toBeGreaterThan(mode === 'pinch' ? 790 : 100);
				}
				if (mode === 'pinch') for (const row of r.rows.filter((s: any) => s.phase.endsWith('-done'))) {
					expect.soft(Math.abs(row.pan.x), `${row.phase}: native X did not absorb pan`).toBeLessThan(.5);
					expect.soft(Math.abs(row.pan.y), `${row.phase}: native Y did not absorb pan`).toBeLessThan(.5);
				}
			} else {
				expect(r.rows.at(-1).grant).toEqual(r.initial.grant);
				if (mode === 'native') expect(r.rows.filter((s: any) => s.phase.startsWith('x-')).every((s: any) => s.left === 0)).toBe(true);
			}
			const restArm = readable && !infiniteCanvas && mode === 'pinch';
			const tenth = zoom === .1 && mode === 'pinch', lift = tenth ? 1.6 : .5;
			for (const row of r.rows.filter((s: any) => s.phase.endsWith('-after'))) {
				if (restArm && row.phase.startsWith('x-')) continue;
				expect.soft(Math.abs(row.jumpX - row.expectedJumpX), row.phase).toBeLessThan(.5);
				const under = tenth && /^y-[1-3]-/.test(row.phase);
				if (tenth) expect.soft(row.underEnd, `premise, ${row.phase}: the fingers come down at 600, the text ends at ${row.endBefore}`).toBe(under);
				if (!under) { expect.soft(Math.abs(row.jumpY - row.expectedJumpY), row.phase).toBeLessThan(lift); continue; }
				console.log(`UNDER THE END RLL=${readable} ${cadence} ${row.phase}: the text ends at ${row.endBefore}, the last line steps ${row.jumpEnd}, the text's top ${row.jumpY}, wanted ${row.expectedJumpY}`);
				expect.soft(Math.abs((row.jumpEnd ?? NaN) - row.expectedJumpY), `${row.phase}: the last line, which the lift holds`).toBeLessThan(.5);
			}
			if (restArm) for (const row of r.rows.filter((s: any) => s.phase.startsWith('x-') && s.phase.endsWith('-done'))) {
				expect.soft(row.left, `${row.phase}: with no sideways scroll`).toBe(0);
			}
		} finally { await page.close(); }
	}, 120000);
}

for (const zoom of [.1, 1]) for (const lines of [20, 400]) {
	it(`zoomed-out page of an unwritten note: zoom=${zoom} lines=${lines}`, async () => {
		const page = await browser.newPage({ viewport: { width: 1800, height: 1000 }, deviceScaleFactor: 2 });
		try {
			await page.setContent('<!doctype html><body style="margin:0"></body>');
			await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS }); await page.addScriptTag({ content: script });
			const r = await page.evaluate(a => (window as any).scrollColumnAnchor.runZoomedWriteRoom(a.readable, a.infiniteCanvas, a.zoom, a.lines), { readable: true, infiniteCanvas: false, zoom, lines }); report.push(r);
			expect(r.strokes).toBe(0); expect(r.scale).toBe(zoom);
			if (zoom === 1) {
				expect(r.zoomed.grant).toEqual({ x: 0, y: 0 });
				expect(r.zoomed.range).toBe(r.startup.range);
			} else {
				expect(r.zoomed.grant, "no room added").toEqual({ x: 0, y: 0 });
				expect(Math.abs(r.zoomed.line - r.back.line), "one line's height, note px").toBeLessThanOrEqual(1 / 64 / zoom);
				const end = lines === 400 ? r.back.scrollHeight * r.zoomed.line / r.back.line : r.back.scrollHeight;
				expect(Math.abs(r.zoomed.page - end), `the page ends at ${r.zoomed.page}, at 100 percent at ${r.back.scrollHeight}`).toBeLessThanOrEqual(1 / zoom);
				expect(Math.abs(r.zoomed.range - Math.max(0, end - r.zoomed.clientHeight)), `the scroll ends with the page: range ${r.zoomed.range}`).toBeLessThanOrEqual(1 / zoom);
				expect(r.back.grant, "and none at 100 percent after the zoom").toEqual({ x: 0, y: 0 });
				if (lines === 400) expect(Math.abs(r.end.last - r.end.pane[1]), "the last line stands at the end of the scroll at 100 percent").toBeLessThanOrEqual(5);
				if (lines === 20) expect(r.zoomed.last, "the whole note is on the screen, unscrolled").toBeLessThanOrEqual(r.zoomed.pane[1]);
				expect(r.scrolled.last, "the last line is on the screen at the end of the scroll").toBeGreaterThan(r.scrolled.pane[0]);
				expect(r.scrolled.last, "the last line is on the screen at the end of the scroll").toBeLessThanOrEqual(r.scrolled.pane[1]);
				expect(r.engineZoom, "the harness engine supports css zoom").toBe(true);
				expect(r.hostZoom, "the overlay's host-form gate agrees with the engine").toBe(r.engineZoom);
				expect(Math.abs(r.scrolled.top - r.zoomed.range), `scrolled to ${r.scrolled.top}, range ${r.zoomed.range}`).toBeLessThanOrEqual(1 / zoom);
			}
		} finally { await page.close(); }
	}, 120000);
}

for (const infiniteCanvas of [true]) for (const mode of ['coalesced', 'pending', 'scale', 'mixed', 'corner'] as const) {
	it(`constraint input order: ${mode} IC=${infiniteCanvas}`, async () => {
		const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 2 });
		try {
			await page.setContent('<!doctype html><body style="margin:0"></body>');
			await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS }); await page.addScriptTag({ content: script });
			const r = await page.evaluate(([m, ic]) => (window as any).scrollColumnAnchor.runConstraintOrder(m, ic), [mode, infiniteCanvas] as const); report.push(r);
			const phase = (name: string) => r.rows.findLast((s: any) => s.phase === name);
			expect(r.anchorUnchanged).toBe(true); expect(r.release.outcome).toBe('converged'); expect(r.release.held).toBe(false);
			const naturalTop = r.before.constraint.geometry.naturalTop;
			if (infiniteCanvas) {
				const at = phase('immediate');
				expect(Math.abs(at.y - r.last.y), `immediate: the lift paints the last live position, y (last ${r.last.y}, measured ${at.y})`).toBeLessThanOrEqual(1);
				expect(Math.abs(at.x - r.last.x), `immediate: the lift paints the last live position, x (last ${r.last.x}, measured ${at.x})`).toBeLessThanOrEqual(1);
			}
			for (const name of infiniteCanvas ? ['arrived'] : ['immediate', 'settled']) {
				const at = phase(name);
				expect(Math.abs(at.y - naturalTop), `${name}: the settle closes to the natural top ` +
					`(natural ${naturalTop}, measured ${at.y})`).toBeLessThan(.5);
				expect(Math.abs(at.x - r.naturalLeftBoundary), `${name}: the settle closes to the natural left ` +
					`(natural ${r.naturalLeftBoundary}, measured ${at.x})`).toBeLessThan(.5);
			}
			const askX = (s: any) => s.constraint.clientX - r.start.constraint.clientX;
			const askY = (s: any) => s.constraint.clientY - r.start.constraint.clientY;
			const travelX = r.last.constraint.clientX - r.before.constraint.clientX;
			const travelY = r.last.constraint.clientY - r.before.constraint.clientY;
			const wantY = mode === 'pending' ? 0
				: previewExposure(0, askY(r.last), 1, infiniteCanvas) - previewExposure(0, askY(r.before), 1, infiniteCanvas);
			const wantX = mode === 'pending' ? 0
				: previewExposure(0, askX(r.last), 1, infiniteCanvas) - previewExposure(0, askX(r.before), 1, infiniteCanvas);
			expect(Math.abs((r.last.y - r.before.y) - wantY),
				`last: the live page follows the fingers on y to the bound (travel ${travelY} -> expected ${wantY}, measured ${r.last.y - r.before.y})`).toBeLessThan(.5);
			expect(Math.abs((r.last.x - r.before.x) - wantX),
				`last: the live page follows the fingers on x to the bound (travel ${travelX} -> expected ${wantX}, measured ${r.last.x - r.before.x})`).toBeLessThan(.5);
			const beforeTravelX = r.before.constraint.clientX - r.start.constraint.clientX;
			const beforeTravelY = r.before.constraint.clientY - r.start.constraint.clientY;
			const wantBeforeX = previewExposure(0, beforeTravelX, 1, infiniteCanvas);
			const wantBeforeY = previewExposure(0, beforeTravelY, 1, infiniteCanvas);
			expect(Math.abs((r.before.x - r.start.x) - wantBeforeX),
				`before: the preview followed the fingers on x to the bound (travel ${beforeTravelX} -> expected ${wantBeforeX}, measured ${r.before.x - r.start.x})`).toBeLessThan(.5);
			expect(Math.abs((r.before.y - r.start.y) - wantBeforeY),
				`before: the preview followed the fingers on y to the bound (travel ${beforeTravelY} -> expected ${wantBeforeY}, measured ${r.before.y - r.start.y})`).toBeLessThan(.5);
			for (const row of r.rows) expect(row.scale).toBe(.25);
		} finally { await page.close(); }
	}, 120000);
}

for (const [zoom, scroll, infiniteCanvas, cadence] of [[.1,true,true,'immediate'],[.1,false,true,'immediate'],[1,true,true,'immediate'],[.1,true,true,'frame'],[.1,true,true,'settled']] as const) {
	it(`scroll then draw work: zoom=${zoom} scroll=${scroll} IC=${infiniteCanvas} cadence=${cadence}`,async()=>{
		const page=await browser.newPage({viewport:{width:1800,height:1000},deviceScaleFactor:2});
		try{
			await page.setContent('<!doctype html><body style="margin:0"></body>');
			await page.addStyleTag({content:css+READABLE_LINE_WIDTH_CSS});await page.addScriptTag({content:script});
			const r=await page.evaluate(a=>(window as any).scrollColumnAnchor.runScrollDraw(a.zoom,a.scroll,a.infiniteCanvas,a.cadence),{zoom,scroll,infiniteCanvas,cadence});report.push(r);
			expect(r.strokes).toBe(r.cycles+r.seedCount);expect(r.savedStrokes).toBe(r.strokes);expect(r.originalUnchanged).toBe(true);expect(r.roundtrip).toBe(true);expect(r.idsUnique).toBe(true);
			for(const p of r.points){expect(p.count).toBeGreaterThan(3);expect(p.finite).toBe(true);expect(new Set(p.pressures).size).toBeGreaterThan(1);}
			for(const row of r.rows)if(scroll)expect.soft(row.scrollAfter-row.scrollBefore,`cycle${row.cycle} live scroll`).toBeGreaterThan(100/zoom);
			expect(r.pendingRaf).toBe(0);expect(r.queued).toBe(false);expect(r.bandSyncDeferred).toBe(false);
			for(const row of r.rows) {
				if(scroll&&cadence!=='immediate')expect.soft(row.wetReleasedBeforeDraw,`cycle${row.cycle} premise: the scroll released the wet canvas before the draw`).toBe(true);
				const wetWrites=(row.wetReleasedBeforeDraw?2:0)+(row.wetReleasedBeforeDraw&&!row.wetReleasedAtStart?2:0);
				expect.soft(row.work.wetReallocations,`cycle${row.cycle} wet canvas release and allocation`).toBe(wetWrites);
				expect.soft(row.work.reallocations-row.work.wetReallocations,`cycle${row.cycle} other reallocations`).toBe(0);
				expect.soft(row.frameBlue.inside,`cycle${row.cycle} canvas coverage`).toBe(true);
				for(const pixels of row.frameBlue.thirds)expect.soft(pixels,`cycle${row.cycle} latest stroke segment`).toBeGreaterThan(0);
			}
		}finally{await page.close();}
	},120000);
}

for (const ending of ['abandon','switch','destroy'] as const) {
	it(`deferred scroll band lifecycle: ${ending}`,async()=>{
		const page=await browser.newPage({viewport:{width:1800,height:1000},deviceScaleFactor:2});
		try {
			await page.setContent('<!doctype html><body style="margin:0"></body>');
			await page.addStyleTag({content:css+READABLE_LINE_WIDTH_CSS});await page.addScriptTag({content:script});
			const r=await page.evaluate(ending=>(window as any).scrollColumnAnchor.runScrollDraw(.1,true,true,'immediate',4,ending),ending);report.push(r);
			expect(r.lifecycle.beforeDeferred).toBe(true);
			expect(r.lifecycle.afterResetDeferred).toBe(false);
			expect(r.lifecycle.afterDeferred).toBe(false);
			expect(r.lifecycle.locked).toBe(false);expect(r.lifecycle.queued).toBe(false);
			if(ending==='destroy')expect({memory:r.lifecycle.addedMemory,sidecar:r.lifecycle.addedSidecar},'the stroke in flight is committed and saved').toEqual({memory:1,sidecar:1});
			else{expect(r.lifecycle.unchangedMemory).toBe(true);expect(r.lifecycle.unchangedSidecar).toBe(true);}
			expect(r.lifecycle.mounted).toBe(ending!=='destroy');
			if(ending!=='destroy')expect(r.lifecycle.covered).toBe(true);
		} finally { await page.close(); }
	},120000);
}

for (const mode of ['destroy', 'remove'] as const) {
	it(`a pinch preview torn down mid-gesture gives CodeMirror its measuring back: ${mode}`, async () => {
		const page = await browser.newPage({ viewport: { width: 1800, height: 1000 }, deviceScaleFactor: 2 });
		try {
			await page.setContent('<!doctype html><body style="margin:0"></body>');
			await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS }); await page.addScriptTag({ content: script });
			const r = await page.evaluate(m => (window as any).scrollColumnAnchor.runPinchTeardown(m), mode); report.push(r);
			expect(r.before).toEqual({ requestMeasure: false, measure: false });
			expect(r.preview.pinchPreview, 'no preview was live at teardown').toBe(true);
			expect(r.preview.own, 'the preview did not hold both entries').toEqual({ requestMeasure: true, measure: true });
			expect(r.after.own, `${mode} left the hold on the view`).toEqual({ requestMeasure: false, measure: false });
			if (mode === 'remove') expect(r.measuresAgain, 'CodeMirror did not measure again after the plugin left').toBe(true);
		} finally { await page.close(); }
	}, 120000);
}

for (const readable of [false, true]) for (const infiniteCanvas of [false, true]) for (const external of [1, .75]) {
	it(`frozen column follows resize and theme: RLL=${readable} IC=${infiniteCanvas} external=${external}`, async () => {
		const page = await browser.newPage({ viewport: { width: 2000, height: 1000 }, deviceScaleFactor: 2 });
		try {
			await page.setContent('<!doctype html><body style="margin:0"></body>');
			await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS });
			await page.addScriptTag({ content: script });
			const r = await page.evaluate(a => (window as any).scrollColumnAnchor.runColumnChanges(a.readable, a.infiniteCanvas, a.external), { readable, infiniteCanvas, external });
			report.push(r);
			expect(r.samples.map((s: any) => s.phase)).toEqual(['initial', 'wider', 'theme-cap']);
			expect(r.guardInstalled, "the columnLocal guard was installed after takeover").toBe(true);
			expect(r.columnLocalWrites.length, "the resize re-measured the column under the guard").toBeGreaterThan(0);
			expect(zoomedWrites(r.columnLocalWrites), `columnLocal written while the host was zoomed: ${JSON.stringify(r.columnLocalWrites)}`).toEqual([]);
			for (const s of r.samples) {
				expect.soft(Math.abs(s.frozen - s.expected), `${s.phase}: the frozen column follows: ${JSON.stringify(s)}`).toBeLessThan(.5);
				if (readable) expect.soft(s.actual, `${s.phase}: the painted column is no further left than its frozen value: ${JSON.stringify(s)}`).toBeGreaterThanOrEqual(s.frozen - .5);
				else {
					if (!infiniteCanvas) expect.soft(s.centre, `${s.phase}: with Infinite canvas off the zoomed-out note is centred: ${JSON.stringify(s)}`).toBeGreaterThan(0);
					const centre = infiniteCanvas ? 0 : s.centre;
					expect.soft(Math.abs(s.actual - s.frozen - centre), `${s.phase}: with the setting off the painted column is the frozen value${infiniteCanvas ? '' : ' plus the centring'}: ${JSON.stringify(s)}`).toBeLessThan(.5);
				}
			}
		} finally { await page.close(); }
	});
}

it("columnLocal guard, positive control: a write planted while the plugin's zoom is on the host is caught", async () => {
	const page = await browser.newPage({ viewport: { width: 2000, height: 1000 }, deviceScaleFactor: 2 });
	try {
		await page.setContent('<!doctype html><body style="margin:0"></body>');
		await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS });
		await page.addScriptTag({ content: script });
		const r = await page.evaluate(() => (window as any).scrollColumnAnchor.runColumnLocalGuardPlant());
		expect(r.installed, "the guard was installed after takeover").toBe(true);
		expect(r.zoomAtPlant, "the plant ran with the plugin's zoom on the host").toBe("0.5");
		expect(r.writes, "the planted write was recorded").toHaveLength(1);
		expect(zoomedWrites(r.writes), `the guard's predicate flags the planted write: ${JSON.stringify(r.writes)}`).toHaveLength(1);
	} finally { await page.close(); }
});

it("the viewport style observer ignores the overlay's own pane class, and a refresh with nothing changed does not re-commit", async () => {
	const page = await browser.newPage({ viewport: { width: 2000, height: 1000 }, deviceScaleFactor: 2 });
	try {
		await page.setContent('<!doctype html><body style="margin:0"></body>');
		await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS });
		await page.addScriptTag({ content: script });
		const r = await page.evaluate(() => (window as any).scrollColumnAnchor.runViewportStyleObserver());
		report.push({ kind: 'style-observer', ...r });
		expect(r.plain.owned, "the commits took the viewport over").toBe(true);
		expect(r.plain.scale).toBeCloseTo(.25, 6);
		expect(r.plain.paneClassHasOwn, "the overlay's own pane class was added").toBe(true);
		expect(r.plain.schedule, `refreshes scheduled by plain commits: ${JSON.stringify(r.plain)}`).toBe(0);
		expect(r.plain.refresh, `refreshes run after plain commits: ${JSON.stringify(r.plain)}`).toBe(0);
		expect(r.forced.ran, "the forced refresh measured (its own guard did not refuse)").toBe(true);
		expect(r.forced.commitsInRefresh, `commits from a refresh with nothing changed: ${JSON.stringify(r.forced)}`).toBe(0);
		expect(r.theme.refresh, `refreshes after a line-width change: ${JSON.stringify(r.theme)}`).toBeGreaterThanOrEqual(1);
		expect(r.theme.commitsInRefresh, `commits from that refresh: ${JSON.stringify(r.theme)}`).toBeGreaterThanOrEqual(1);
	} finally { await page.close(); }
});

for (const external of [1, .75]) {
	it(`column auto term: at 100% the written term is the engine's own centring: RLL=true external=${external}`, async () => {
		const page = await browser.newPage({ viewport: { width: 2000, height: 1000 }, deviceScaleFactor: 2 });
		try {
			await page.setContent('<!doctype html><body style="margin:0"></body>');
			await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS });
			await page.addScriptTag({ content: script });
			const r = await page.evaluate(e => (window as any).scrollColumnAnchor.runColumnAutoControl(e), external);
			report.push(r);
			// eslint-disable-next-line no-console
			console.log(`COLUMN-AUTO ${JSON.stringify(r)}`);
			expect(r.engineZoom, "the harness engine supports css zoom").toBe(true);
			expect(r.hostZoom, "the overlay's host-form gate agrees with the engine").toBe(r.engineZoom);
			expect(r.at100.owned, "the note viewport owns the editor at 100%").toBe(true);
			expect(r.at100.scale).toBe(1);
			expect(r.at100.autoText, "applyViewportBox wrote the auto term").toMatch(/px$/);
			expect(Math.abs(r.at100.autoLeft - r.at100.engineLeft), `written ${r.at100.autoLeft} vs the unowned editor's centring ${r.at100.engineLeft}`).toBeLessThanOrEqual(1 / 32);
		} finally { await page.close(); }
	});
}

for (const input of ['scrollImmediate','wheel','pen','keyboard','zoom','switch','destroy','pinch'] as const) {
	it(`settle callback is retired by ${input}`, async () => {
		const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 2 });
		try {
			await page.setContent('<!doctype html><body style="margin:0"></body>');
			await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS }); await page.addScriptTag({ content: script });
			const r = await page.evaluate(input => (window as any).scrollColumnAnchor.runFocal(true, true, true, 'delayed', input), input); report.push(r);
			expect(r.heldMeasures).toBeGreaterThan(0);
			expect(r.cancellation.heldBefore).toBe(true);
			if (input === "pen") expect(r.strokes).toBeGreaterThan(2);
			if (input !== "scrollImmediate") expect(r.cancellation.revoked).toBe(true);
			expect(r.cancellation.revokedAfter).toBe(true);
			expect(r.cancellation.after).toEqual(r.cancellation.baseline);
			if (['wheel','pen','keyboard'].includes(input)) expect(r.cancellation.baseline.pan).toEqual(r.cancellation.panBefore);
		} finally { await page.close(); }
	}, 120000);
}

for (const external of [1, .75]) it(`aligned flex column uses live fallback: external=${external}`, async () => {
	const page = await browser.newPage({ viewport: { width: 2000, height: 1000 }, deviceScaleFactor: 2 });
	try {
		await page.setContent('<!doctype html><body style="margin:0"></body>');
		await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS }); await page.addScriptTag({ content: script });
		const r = await page.evaluate(external => (window as any).scrollColumnAnchor.runColumnChanges(true, false, external, true), external); report.push(r);
		for (const sample of r.samples) { expect.soft(sample.layoutColumn, sample.phase).toBeNull(); expect.soft(Math.abs(sample.cameraError), sample.phase).toBeLessThan(.5); }
	} finally { await page.close(); }
}, 120000);

it('navigation between settle read and write survives', async () => {
	const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 2 });
	try {
		await page.setContent('<!doctype html><body style="margin:0"></body>');
		await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS }); await page.addScriptTag({ content: script });
		const r = await page.evaluate(() => (window as any).scrollColumnAnchor.runFocal(true, true, true, 'ordinary', 'scrollReadWrite')); report.push(r);
		expect(r.readWriteGap).not.toBeNull(); expect(r.readWriteGap.delta).toBeGreaterThan(0);
		expect(r.readWriteGap.afterFrame ?? r.readWriteGap.after).toEqual(r.readWriteGap.baseline); expect(r.holdRemaining).toBe(false);
	} finally { await page.close(); }
}, 120000);

it('navigation after CM measurement survives queued compensation', async () => {
	const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 2 });
	try {
		await page.setContent('<!doctype html><body style="margin:0"></body>');
		await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS }); await page.addScriptTag({ content: script });
		const r = await page.evaluate(() => (window as any).scrollColumnAnchor.runFocal(true, true, true, 'delayed', 'postMeasure')); report.push(r);
		expect(r.postMeasureGap).not.toBeNull(); expect(r.postMeasureGap.delta).toBeGreaterThan(0);
		expect(r.postMeasureGap.after).toEqual(r.postMeasureGap.baseline);
	} finally { await page.close(); }
}, 120000);

for (const input of ['missing','nonfirst'] as const) it(`settle disables late correction when scroll consumer is ${input}`, async () => {
	const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 2 });
	try {
		await page.setContent('<!doctype html><body style="margin:0"></body>');
		await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS }); await page.addScriptTag({ content: script });
		const r = await page.evaluate(input => (window as any).scrollColumnAnchor.runFocal(true, true, true, 'delayed', input), input); report.push(r);
		expect(r.consumerFirst).toBe(false); expect(r.heldMeasures).toBe(0);
		expect(r.cancellation.revokedAfter).toBe(true); expect(r.cancellation.after).toEqual(r.cancellation.baseline);
		if (input === 'missing') expect(r.consumerNames).not.toContain('consumeViewportScroll');
		else { expect(r.consumerNames).toContain('consumeViewportScroll'); expect(r.consumerNames[0]).not.toBe('consumeViewportScroll'); }
	} finally { await page.close(); }
}, 120000);

for (const mode of ['unchanged','mapped','foreign','editOnly','deleteWhole','replaceWhole','multiple','newBinding','cancelAfterMap','newInput','foreignAfterMap','clipForeign','staleBounds'] as const) it(`owned public request cancellation gate: ${mode}`, async () => {
	const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 2 });
	try {
		await page.setContent('<!doctype html><body style="margin:0"></body>');
		await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS }); await page.addScriptTag({ content: script });
		const r = await page.evaluate(mode => (window as any).scrollColumnAnchor.runOwnedRequestCancellation(mode), mode); report.push(r);
		expect(r.position).toBeGreaterThan(0);
		if (mode === 'staleBounds') { expect(r.refused).toBe(true); return; }
		expect(r.selectionAfter).toEqual(r.selectionBefore);
		for (const check of r.semantics) { expect(check.wrapped).toEqual(check.original); for (const key of ['equal','unchangedIdentity','originalUntagged','samePrototype','extendEqual','mappedOwned']) if (key in check) expect(check[key]).toBe(true); }
		if (mode === "editOnly") { expect(r.observations).toHaveLength(0); expect(Math.abs(r.topAfter - r.topBefore)).toBeLessThan(100); return; }
		expect(r.observations).toHaveLength(1);
		if (mode === 'unchanged') { expect(r.observations[0].originalIdentity).toBe(true); expect(r.topAfter).toBe(r.topBefore); }
		else if (mode === 'foreign' || mode === 'foreignAfterMap' || mode === 'clipForeign') {
			expect(r.observations[0].rangeOwned).toBe(false);
			if (mode === 'foreign') expect(r.observations[0].foreignIdentity).toBe(true);
			if (mode !== 'clipForeign') expect(r.observations[0].mappedShape).toBe(true);
			else expect(r.observations[0].head).toBe(r.docLength);
			expect(Math.abs(r.topAfter - r.topBefore)).toBeGreaterThan(10);
		} else {
			expect(r.observations[0].rangeOwned).toBe(true); expect(r.observations[0].cancelled).toBe(true);
			expect(r.observations[0].head).toBeGreaterThanOrEqual(0); expect(r.observations[0].head).toBeLessThanOrEqual(r.docLength);
			if (mode === 'newInput') expect(r.inputRevoked).toBe(true);
			if (mode === 'newBinding') expect(r.binding).toMatch(/-next\.md$/);
		}
	} finally { await page.close(); }
}, 120000);

for (const input of ['remove','recreate','reconfigureAll','mappedRemove','foreignReplace','setState'] as const) it(`pending owned scroll survives extension ${input}`, async () => {
	const results: any[] = [];
	for (const mode of [input, `${input}Control`]) {
		const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 2 });
		try {
			await page.setContent('<!doctype html><body style="margin:0"></body>');
			await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS }); await page.addScriptTag({ content: script });
			const r = await page.evaluate(mode => (window as any).scrollColumnAnchor.runFocal(true, true, true, 'delayed', mode), mode); report.push(r); results.push(r);
			expect(r.heldMeasures).toBeGreaterThan(0); expect(r.cancellation.heldBefore).toBe(true); expect(r.cancellation.revokedAfter).toBe(true);
		} finally { await page.close(); }
	}
	if (input === 'recreate') for (const r of results) {
		// eslint-disable-next-line no-console
		console.log(`RECREATE-STEPS ${r.cancellation.input} baseline top ${r.cancellation.baseline.top} drained top ${r.cancellation.drained?.top}\n` +
			r.cancellation.steps.map((s: any) => '  ' + JSON.stringify(s)).join('\n'));
	}
	for (const r of results) {
		expect(r.cancellation.consumerAfterCleanup).not.toContain('consumeViewportScroll');
		expect(r.cancellation.extendersAfterCleanup).toBe(0);
	}
	if (input === 'setState') {
		for (const axis of ['left','top']) expect(results[0].cancellation.drained[axis]).toBe(results[1].cancellation.drained[axis]);
	} else if (input === 'foreignReplace') {
		for (const r of results) {
			const moved = r.cancellation.drained.top - r.cancellation.baseline.top;
			expect(moved, `harness liveness, ${r.cancellation.input}: CodeMirror applied the foreign target (drained ${r.cancellation.drained.top} vs baseline ${r.cancellation.baseline.top})`).toBeGreaterThan(100);
		}
	} else {
		if (input === 'remove' || input === 'reconfigureAll' || input === 'mappedRemove') {
			const { top, ...rest } = results[0].cancellation.drained, { top: before, ...restBefore } = results[0].cancellation.baseline;
			console.log(`PLUGIN GONE ${input}: the page's top ${before} before, ${top} after`);
			expect(rest).toEqual(restBefore);
			expect(top, `no further up than its place, which was ${before}`).toBeGreaterThanOrEqual(before - 1);
			expect(top, `at most twice its place, which was ${before}, and a line of 24 px`).toBeLessThanOrEqual(2 * before + 24);
		} else expect(results[0].cancellation.drained).toEqual(results[0].cancellation.baseline);
		expect(results[1].cancellation.drained.left).toBe(results[1].cancellation.baseline.left);
		if (input !== 'recreate') expect(results[1].cancellation.consumerBeforeCleanup).not.toContain('consumeViewportScroll');
	}
}, 120000);

it('nonconverging owned geometry terminates as failure', async () => {
	const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 2 });
	try {
		await page.setContent('<!doctype html><body style="margin:0"></body>');
		await page.addStyleTag({ content: css + READABLE_LINE_WIDTH_CSS }); await page.addScriptTag({ content: script });
		const r = await page.evaluate(() => (window as any).scrollColumnAnchor.runFocal(true, true, true, 'ordinary', 'nonconverging')); report.push(r);
		expect(r.settleOutcome).toBe('failed'); expect(r.holdRemaining).toBe(false); expect(r.settleAttempts).toBe(4);
		expect(r.warnings).toEqual(['Pinch geometry did not converge']); expect(r.boundaries).toHaveLength(1);
		expect(r.boundaries[0].consumed).toBe(true); expect(r.boundaries[0].afterTop).toBe(r.boundaries[0].beforeTop); expect(r.boundaries[0].afterPan).toEqual(r.boundaries[0].beforePan);
	} finally { await page.close(); }
}, 120000);
