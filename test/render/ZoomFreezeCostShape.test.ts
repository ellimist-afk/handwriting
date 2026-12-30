import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

declare const process: { env: Record<string, string | undefined> };
let browser: Browser, bundle: string;
const report: unknown[] = [];

beforeAll(async () => {
	const b = await build({
		entryPoints: [fileURLToPath(new URL("./scrollColumnAnchorPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./androidObsidianStub.ts", import.meta.url)) },
	});
	bundle = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);

afterAll(async () => {
	await browser?.close();
	if (process.env.HW_S93_SHAPE_REPORT) writeFileSync(process.env.HW_S93_SHAPE_REPORT, JSON.stringify(report, null, 1));
});

const PANE = { w: 945, h: 834 } as const;
const STROKES = 200;
const SAMPLES = 2_000;
const STEPS = 24;

const ARMS = [
	{ name: "span 400, at the origin", span: 400, scroll: 0, anchor: "origin" },
	{ name: "span 30000, at the origin", span: 30_000, scroll: 0, anchor: "origin" },
	{ name: "span 400, at scroll 40000", span: 400, scroll: 40_000, anchor: "camera" },
	{ name: "span 30000, at scroll 40000", span: 30_000, scroll: 40_000, anchor: "camera" },
] as const;

for (const arm of ARMS) it(`cost shape at ${STROKES} x ${SAMPLES} points: ${arm.name}`, async () => {
	const page = await browser.newPage({ viewport: { width: PANE.w, height: PANE.h }, deviceScaleFactor: 2 });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(e.message));

	try {
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addScriptTag({ content: bundle });
		await page.evaluate(() => {
			(window as any).__s93tasks = [];
			try {
				new PerformanceObserver(list => {
					for (const entry of list.getEntries()) (window as any).__s93tasks.push(entry.duration);
				}).observe({ entryTypes: ["longtask"] });
			} catch { }
		});
		await page.evaluate(([pane, scroll]) => (window as any).scrollColumnAnchor.runTearMount(1, scroll, pane, true, { fx: 0.5, fy: 0.5 }),
			[{ w: PANE.w, h: PANE.h }, arm.scroll] as const);
		await page.evaluate(() => (window as any).scrollColumnAnchor.setScrollExpansionEnabled(true));

		const seed = await page.evaluate(([n, s, span, anchor]) =>
			(window as any).scrollColumnAnchor.runTearSeedExtentInk(n, s, span, anchor),
			[STROKES, SAMPLES, arm.span, arm.anchor] as const);
		const scrolled = await page.evaluate(() => (window as any).scrollColumnAnchor.runTearRead());
		await page.evaluate(() => { (window as any).__s93tasks = []; });

		const pinch = (from: number, to: number) => page.evaluate(([f, t, steps, cx, cy]) =>
			(window as any).scrollColumnAnchor.runTearPinchCounted(f, t, steps, cx, cy),
			[from, to, STEPS, PANE.w / 2, PANE.h / 2] as const) as Promise<any>;

		const out = await pinch(1, 0.3);
		const back = await pinch(0.3, 1);

		const commits = [...(out.commits ?? []), ...(back.commits ?? [])] as { ms: number; intersecting: number; delta: Record<string, number>; backing: unknown }[];
		const worst = commits.reduce<typeof commits[number] | null>((w, r) => (w === null || r.ms > w.ms ? r : w), null);
		const tasks = await page.evaluate(() => (window as any).__s93tasks as number[]).catch(() => [] as number[]);
		const longest = tasks.length ? Math.round(Math.max(...tasks)) : 0;
		const usPerClose = worst && worst.delta.closePath ? Math.round(worst.ms * 1000 / worst.delta.closePath * 100) / 100 : null;

		report.push({
			arm: arm.name, span: arm.span, scroll: arm.scroll, anchor: arm.anchor, strokes: STROKES, samples: SAMPLES,
			seed, scrolled: { scroll: scrolled.scroll, cssScale: scrolled.cssScale },
			strokesStored: out.after?.strokes, longest, endPinchOutMs: out.endPinchMs, endPinchBackMs: back.endPinchMs,
			worstCommitMs: worst?.ms ?? null, worstCommitIntersecting: worst?.intersecting ?? null,
			worstCommitDelta: worst?.delta ?? null, usPerCloseUpperBound: usPerClose,
			backingBefore: out.backingBefore, backingAfterOut: out.backingAfter, backingAfterIn: back.backingAfter,
			commits: commits.map(c => ({ ms: c.ms, intersecting: c.intersecting, closePath: c.delta.closePath, beginPath: c.delta.beginPath, clearRect: c.delta.clearRect, backing: c.backing })),
			totals: back.totals, errors,
		});

		expect(errors, "no page errors during the gesture").toEqual([]);
		expect(out.after?.strokes, "premise: the seeded strokes are in the note").toBe(STROKES + 1);
		expect(worst?.intersecting ?? 0, `premise: the camera's cull keeps some of the seeded ink (worst commit kept ${worst?.intersecting ?? 0} of ${STROKES + 1})`).toBeGreaterThan(0);
	} finally {
		await page.close();
	}
}, 600_000);
