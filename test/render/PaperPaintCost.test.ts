import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";

declare const process: { env: Record<string, string | undefined> };
let browser: Browser, viewportScript: string;

beforeAll(async () => {
	const bv = await build({
		entryPoints: [fileURLToPath(new URL("./noteViewportCameraPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./androidObsidianStub.ts", import.meta.url)) },
	});
	viewportScript = bv.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);

afterAll(async () => {
	await browser?.close();
});

const gated = process.env.HW_PAPER_COST === "1" ? it : it.skip;

const TRACE_CATEGORIES = (process.env.HW_LAG_TRACE_CATS ??
	"devtools.timeline,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.stack,disabled-by-default-devtools.timeline.frame,blink.user_timing,blink"
).split(",");

type TraceEvent = { name: string; ts: number; dur?: number; cat?: string; ph?: string; pid?: number; tid?: number; args?: any };

function parseTrace(buffer: any): TraceEvent[] {
	try {
		const d = JSON.parse(buffer.toString("utf8"));
		return Array.isArray(d) ? d : (d.traceEvents ?? []);
	} catch {
		return [];
	}
}

function mainThreadKeys(events: TraceEvent[]): Set<string> {
	const keys = new Set<string>();
	for (const e of events) if (e.ph === "M" && e.name === "thread_name" && e.args?.name === "CrRendererMain") keys.add(`${e.pid}:${e.tid}`);
	return keys;
}

function marksByPrefix(events: TraceEvent[], prefix: string): { i: number; ts: number }[] {
	return events
		.filter(e => typeof e.name === "string" && e.name.startsWith(prefix) && String(e.cat ?? "").includes("blink.user_timing"))
		.map(e => ({ i: Number(e.name.slice(prefix.length)), ts: e.ts }))
		.sort((a, b) => a.ts - b.ts);
}

function bucketByMarks(events: TraceEvent[], marks: { i: number; ts: number }[], include: (e: TraceEvent) => boolean): Map<number, { ms: number; counts: Record<string, number> }> {
	const buckets = new Map<number, { ms: number; counts: Record<string, number> }>();
	for (const m of marks) buckets.set(m.i, { ms: 0, counts: {} });
	for (const e of events) {
		if (!include(e)) continue;
		let frame: number | null = null;
		for (const m of marks) { if (m.ts >= e.ts) { frame = m.i; break; } }
		if (frame === null) continue;
		const b = buckets.get(frame)!;
		b.ms += (e.dur ?? 0) / 1000;
		b.counts[e.name] = (b.counts[e.name] ?? 0) + 1;
	}
	return buckets;
}

async function previewArm(paperClass: string | null, extraCss = "") {
	const page = await browser.newPage({ viewport: { width: 700, height: 540 }, deviceScaleFactor: 2 });
	try {
		await page.setContent(`<!doctype html><body class="${paperClass ?? ""}" style="--background-modifier-border:#777; background:white"></body>`);
		await page.addStyleTag({ content: css + readFileSync(fileURLToPath(new URL("./noteViewportCamera.css", import.meta.url)), "utf8") });
		if (extraCss) await page.addStyleTag({ content: extraCss });
		await page.addScriptTag({ content: viewportScript });
		await page.evaluate(() => (window as any).viewportFixture.setup("preview-cost"));

		const dispatch = (type: string, id: number, x: number, y: number, isPrimary: boolean) =>
			page.evaluate(a => {
				const target = document.elementFromPoint(a.x, a.y);
				target?.dispatchEvent(new PointerEvent(a.type, { bubbles: true, cancelable: true, pointerType: "touch", pointerId: a.id, isPrimary: a.isPrimary, clientX: a.x, clientY: a.y, buttons: 1, width: 8, height: 8 }));
			}, { type, id, x, y, isPrimary });
		const settleFrame = () => page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => r())));
		const mark = (name: string) => page.evaluate(n => { performance.mark(n); }, name);

		await browser.startTracing(page, { categories: TRACE_CATEGORIES });

		const STEPS = 30;
		await dispatch("pointerdown", 701, 250, 250, true);
		await dispatch("pointerdown", 702, 350, 250, false);
		for (let i = 0; i < STEPS; i++) {
			const spread = 100 - (90 * (i + 1)) / STEPS;
			await dispatch("pointermove", 701, 300 - spread / 2, 250, true);
			await dispatch("pointermove", 702, 300 + spread / 2, 250, false);
			await settleFrame();
			await mark(`hw-paper-frame-${i}`);
		}

		const traceBuffer = await browser.stopTracing();
		const events = parseTrace(traceBuffer);
		const mainKeys = mainThreadKeys(events);
		const rendererPids = new Set([...mainKeys].map(k => k.split(":")[0]!));
		const marks = marksByPrefix(events, "hw-paper-frame-");

		const paintNonZero = events.some(e => e.name === "Paint" && mainKeys.has(`${e.pid}:${e.tid}`) && (e.dur ?? 0) > 0);
		const rasterNonZero = events.some(e => e.name === "RasterTask" && rendererPids.has(String(e.pid)) && (e.dur ?? 0) > 0);

		const firstMarkTs = marks.length ? marks[0]!.ts : -Infinity;
		let mainPaintMs = 0, rasterMs = 0, drawFrameCount = 0;
		for (const e of events) {
			if (e.ts < firstMarkTs) continue;
			if (e.name === "Paint" && mainKeys.has(`${e.pid}:${e.tid}`)) mainPaintMs += (e.dur ?? 0) / 1000;
			else if (e.name === "RasterTask" && rendererPids.has(String(e.pid))) rasterMs += (e.dur ?? 0) / 1000;
			else if (e.name === "DrawFrame") drawFrameCount++;
		}
		const totalMs = mainPaintMs + rasterMs;

		const paintBuckets = bucketByMarks(events, marks, e => e.name === "Paint" && mainKeys.has(`${e.pid}:${e.tid}`));
		const frames = marks.map(m => ({ i: m.i, paintMs: paintBuckets.get(m.i)!.ms }));

		return { framesCaptured: marks.length, mainThreadFound: mainKeys.size > 0, paintNonZero, rasterNonZero, mainPaintMs, rasterMs, drawFrameCount, totalMs, frames };
	} finally {
		await page.close();
	}
}

const CONTROL_CSS = `.cm-scroller { background-image: ${Array.from({ length: 32 }, (_, i) =>
	`repeating-linear-gradient(${i * 11}deg, rgba(0,0,0,0.02) 0, rgba(0,0,0,0.02) 1px, transparent 1px, transparent 6px)`).join(", ")}; }`;

gated("cost gate: paper off/lines/grid at a 1.0 -> 0.1 preview sweep held with no commit, main-thread paint + any-thread raster ms, positive control", async () => {
	const off = await previewArm(null);
	const lines = await previewArm("handwriting-paper-lines");
	const grid = await previewArm("handwriting-paper-grid");
	const control = await previewArm(null, CONTROL_CSS);
	const offB = await previewArm(null);

	for (const [label, r] of [["off", off], ["lines", lines], ["grid", grid], ["control", control], ["off-b", offB]] as const) {
		expect(r.mainThreadFound, `${label}: CrRendererMain thread found in the trace`).toBe(true);
		expect(r.paintNonZero, `${label}: at least one nonzero main-thread Paint event`).toBe(true);
		expect(r.rasterNonZero, `${label}: at least one nonzero renderer-process RasterTask event`).toBe(true);
		expect(r.framesCaptured, `${label}: at least 20 marked preview frames captured`).toBeGreaterThanOrEqual(20);
	}

	const ratioGridOverOff = off.totalMs > 0 ? grid.totalMs / off.totalMs : null;
	const ratioLinesOverOff = off.totalMs > 0 ? lines.totalMs / off.totalMs : null;
	const ratioControlOverOff = off.totalMs > 0 ? control.totalMs / off.totalMs : null;
	const drift = off.totalMs > 0 ? Math.abs(offB.totalMs - off.totalMs) / off.totalMs : null;

	const record = {
		at: new Date().toISOString(),
		gesture: "held two-finger pinch, 1.0 -> 0.1 preview sweep (spread 100->10px), NEVER lifted (no commit), 30 steps, one performance.mark per settled frame",
		off: { framesCaptured: off.framesCaptured, totalMs: off.totalMs, mainPaintMs: off.mainPaintMs, rasterMs: off.rasterMs, drawFrameCount: off.drawFrameCount, frames: off.frames },
		lines: { framesCaptured: lines.framesCaptured, totalMs: lines.totalMs, mainPaintMs: lines.mainPaintMs, rasterMs: lines.rasterMs, drawFrameCount: lines.drawFrameCount, frames: lines.frames },
		grid: { framesCaptured: grid.framesCaptured, totalMs: grid.totalMs, mainPaintMs: grid.mainPaintMs, rasterMs: grid.rasterMs, drawFrameCount: grid.drawFrameCount, frames: grid.frames },
		control: { framesCaptured: control.framesCaptured, totalMs: control.totalMs, mainPaintMs: control.mainPaintMs, rasterMs: control.rasterMs, drawFrameCount: control.drawFrameCount, frames: control.frames, css: "32 stacked repeating-linear-gradient layers on .cm-scroller" },
		offB: { framesCaptured: offB.framesCaptured, totalMs: offB.totalMs },
		ratioGridOverOff, ratioLinesOverOff, ratioControlOverOff, drift,
		threshold: "paper grid (worst case) <= 1.25x paper off - NOT asserted here for grid/lines, read from this JSON.",
		void: !(ratioControlOverOff !== null && ratioControlOverOff > 1.25) || drift === null || drift > 0.10,
	};
	// eslint-disable-next-line no-console
	console.log(`PAPERCOST off=${off.totalMs}ms grid=${grid.totalMs}ms(${ratioGridOverOff}) lines=${lines.totalMs}ms(${ratioLinesOverOff}) control=${control.totalMs}ms(${ratioControlOverOff}) drift=${drift} void=${record.void}`);
	if (process.env.HW_PAPER_COST_REPORT) writeFileSync(process.env.HW_PAPER_COST_REPORT, JSON.stringify(record, null, 1));

	expect(ratioControlOverOff, "positive control (32 gradient layers) must cost more than 1.25x paper-off, or this instrument is VOID").toBeGreaterThan(1.25);
	expect(drift, "off measured again at the end must be comparable to the first off").not.toBeNull();
	expect(drift!, "off-b vs off must agree within 10%, or the run drifted and every ratio above is VOID").toBeLessThanOrEqual(0.10);
});
