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
	if (process.env.HW_S93_TOUCH_REPORT) writeFileSync(process.env.HW_S93_TOUCH_REPORT, JSON.stringify(report, null, 1));
});

const PANE = { w: 945, h: 834 } as const;
const ALIVE_MS = 3_000;
const GESTURE_MS = 30_000;
const MOVES = 60;

for (const infiniteCanvas of [true]) it(`CDP touch pinch through the real listeners, IC ${infiniteCanvas ? "on" : "off"}`, async () => {
	const context = await browser.newContext({ viewport: { width: PANE.w, height: PANE.h }, deviceScaleFactor: 2, hasTouch: true, isMobile: false });
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(e.message));
	const warnings: string[] = [];
	page.on("console", m => { if (m.type() === "warning" || m.type() === "error") warnings.push(m.text()); });
	const cdp = await context.newCDPSession(page);

	const alive = async () => await Promise.race([
		page.evaluate(() => 1).then(() => "alive" as const).catch(() => "closed" as const),
		new Promise<"wedged">(resolve => setTimeout(() => resolve("wedged"), ALIVE_MS)),
	]);

	const cx = PANE.w / 2, cy = PANE.h / 2;
	const points = (spread: number) => [
		{ x: cx - spread / 2, y: cy, id: 1, radiusX: 12, radiusY: 12, force: 1 },
		{ x: cx + spread / 2, y: cy, id: 2, radiusX: 12, radiusY: 12, force: 1 },
	];
	const pinch = async (from: number, to: number) => {
		await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points(from) });
		for (let i = 1; i <= MOVES; i++) {
			await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points(from + (to - from) * i / MOVES) });
		}
		await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	};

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
		await page.evaluate(([pane]) => (window as any).scrollColumnAnchor.runTearMount(1, 0, pane, true, { fx: 0.5, fy: 0.5 }),
			[{ w: PANE.w, h: PANE.h }] as const);
		await page.evaluate(ic => (window as any).scrollColumnAnchor.setScrollExpansionEnabled(ic), infiniteCanvas);

		expect(await alive(), "premise: the page answers before any touch").toBe("alive");

		const run = async (label: string, from: number, to: number) => {
			const began = Date.now();
			const outcome = await Promise.race([
				pinch(from, to).then(() => "returned" as const).catch((e: Error) => `threw: ${e.message}` as const),
				new Promise<"did not return">(resolve => setTimeout(() => resolve("did not return"), GESTURE_MS)),
			]);
			return { label, ms: Date.now() - began, outcome };
		};

		const out = await run("touch pinch out (spread 600 -> 120)", 600, 120);
		const aliveAfterOut = await alive();
		const back = await run("touch pinch in (spread 120 -> 600)", 120, 600);
		const aliveAfterIn = await alive();

		const sawPinch = await page.evaluate(() => {
			const overlay = (window as any).scrollColumnAnchor ? (window as any).__s93overlay : null;
			return overlay ? { scale: overlay.scale, pinchScaleNow: overlay.pinchScaleNow } : null;
		}).catch(() => null);
		const zoom = await page.evaluate(() => (window as any).scrollColumnAnchor.runTearRead?.()).catch(() => null);

		const tasks = await page.evaluate(() => (window as any).__s93tasks as number[]).catch(() => [] as number[]);
		const longest = tasks.length ? Math.round(Math.max(...tasks)) : 0;
		report.push({ infiniteCanvas, moves: MOVES, out, back, aliveAfterOut, aliveAfterIn, longest, tasks: tasks.length, sawPinch, zoom, errors, warnings: warnings.slice(0, 5) });

		expect(errors, "no page errors during the gesture").toEqual([]);
		expect(aliveAfterOut, `after the touch zoom-out the page answers within ${ALIVE_MS} ms`).toBe("alive");
		expect(aliveAfterIn, `after the touch zoom-in the page answers within ${ALIVE_MS} ms`).toBe("alive");
		expect(longest, `longest single task across ${MOVES * 2} dispatched touch moves, ms`).toBeLessThan(1_000);
	} finally {
		await context.close();
	}
}, 180_000);

it("canvas off: a two-finger pinch does nothing - scale stays 1, the text stays put, the zoom bar reads busy", async () => {
	const page = await browser.newPage({ viewport: { width: PANE.w, height: PANE.h }, deviceScaleFactor: 2 });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(e.message));

	const scaleRead = () => page.evaluate(() => (window as any).scrollColumnAnchor.runTearScaleRead()) as Promise<{ pinchScaleNow: number; cssScale: number; busy: boolean }>;
	const textRect = async () => (await page.evaluate(() => (window as any).scrollColumnAnchor.runTearRead())).rects.text as { l: number; t: number };
	const pinch = () => page.evaluate(([cx, cy]) => (window as any).scrollColumnAnchor.runTearPinch(1, 0.4, 20, cx, cy), [PANE.w / 2, PANE.h / 2] as const);
	const readTouchAction = () => page.evaluate(() => {
		const el = document.querySelector(".cm-scroller") as HTMLElement | null;
		return el ? { inline: el.style.touchAction, computed: getComputedStyle(el).touchAction } : null;
		});
	const mount = async (infiniteCanvas: boolean) => {
		await page.evaluate(([pane]) => (window as any).scrollColumnAnchor.runTearMount(1, 0, pane, true, { fx: 0.5, fy: 0.5 }),
			[{ w: PANE.w, h: PANE.h }] as const);
		await page.evaluate(ic => (window as any).scrollColumnAnchor.setScrollExpansionEnabled(ic), infiniteCanvas);
	};

	try {
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addScriptTag({ content: bundle });

		await mount(true);
		const onBefore = await scaleRead();
		await pinch();
		const onAfter = await scaleRead();
		const touchActionOn = await readTouchAction();
		await page.evaluate(() => (window as any).scrollColumnAnchor.runTearTeardown());

		await mount(false);
		const offBefore = await scaleRead();
		const textBefore = await textRect();
		await pinch();
		const offAfter = await scaleRead();
		const textAfter = await textRect();
		const touchActionOff = await readTouchAction();

		report.push({ pin: "canvas-off refusal", control: { before: onBefore.pinchScaleNow, after: onAfter.pinchScaleNow, busy: onAfter.busy }, off: { before: offBefore.pinchScaleNow, after: offAfter.pinchScaleNow, busy: offAfter.busy, cssScale: offAfter.cssScale }, textBefore, textAfter, errors });

		expect(errors, "no page errors during either gesture").toEqual([]);

		expect(onBefore.pinchScaleNow, "control premise: the canvas-on mount starts at 100%").toBeCloseTo(1, 3);
		expect(onBefore.busy, "control premise: the zoom bar is live with the canvas on").toBe(false);
		expect(Math.abs(onAfter.pinchScaleNow - 1), `control: with the canvas ON the same pinch moved the scale (read ${onAfter.pinchScaleNow})`).toBeGreaterThan(0.05);

		expect(offBefore.pinchScaleNow, "premise: the canvas-off note starts at 100%").toBe(1);
		expect(offAfter.pinchScaleNow, "canvas off: the note's scale after the pinch").toBe(1);
		expect(offAfter.cssScale, "canvas off: the painted scale after the pinch").toBeCloseTo(1, 3);
		expect(offAfter.busy, "canvas off: the zoom bar, its buttons, Fit and the zoom commands read busy").toBe(true);
		expect(Math.abs(textAfter.l - textBefore.l), "canvas off: the text's screen left after the pinch").toBeLessThanOrEqual(0.5);
		expect(Math.abs(textAfter.t - textBefore.t), "canvas off: the text's screen top after the pinch").toBeLessThanOrEqual(0.5);
		expect(touchActionOff?.computed, "canvas off: the surface the router guards hands the pinch to the host").toBe("pinch-zoom");
		expect(touchActionOn?.computed, `canvas on: the guard holds the surface instead (read "${touchActionOn?.computed}")`).not.toBe("pinch-zoom");
	} finally {
		await page.close();
	}
}, 180_000);
