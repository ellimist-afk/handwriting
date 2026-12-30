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
	if (process.env.HW_S93_REPORT) writeFileSync(process.env.HW_S93_REPORT, JSON.stringify(report, null, 1));
});

const PANE = { w: 945, h: 834 } as const;
const ALIVE_MS = 3_000;
const GESTURE_MS = 20_000;

type Probe = { phase: string; alive: "alive" | "wedged" | "closed"; longestTaskMs: number; tasks: number };

const ICS = [
	{ name: "IC on", infiniteCanvas: true },
] as const;

const STEPS = [8, 100, 400] as const;

const ARMS = ICS.flatMap(ic => STEPS.map(steps => ({ ...ic, steps, name: `${ic.name}, ${steps} steps` })));

for (const arm of ARMS) it(`plain Markdown note, touch pinch out then in, ${arm.name}: the page keeps answering`, async () => {
	const page = await browser.newPage({ viewport: { width: PANE.w, height: PANE.h }, deviceScaleFactor: 2 });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(e.message));
	const warnings: string[] = [];
	page.on("console", m => { if (m.type() === "warning" || m.type() === "error") warnings.push(m.text()); });
	const probes: Probe[] = [];
	const timings: { label: string; ms: number; outcome: string }[] = [];

	const probe = async (phase: string): Promise<Probe> => {
		const alive = await Promise.race([
			page.evaluate(() => 1).then(() => "alive" as const).catch(() => "closed" as const),
			new Promise<"wedged">(resolve => setTimeout(() => resolve("wedged"), ALIVE_MS)),
		]);
		const tape = alive === "alive"
			? await page.evaluate(() => (window as any).__s93tasks as number[]).catch(() => [] as number[])
			: [];
		const p: Probe = { phase, alive, longestTaskMs: tape.length ? Math.round(Math.max(...tape)) : 0, tasks: tape.length };
		probes.push(p);
		return p;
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
		await page.evaluate(ic => (window as any).scrollColumnAnchor.setScrollExpansionEnabled(ic), arm.infiniteCanvas);

		const mounted = await probe("after mount");
		expect(mounted.alive, "premise: the page answers before any pinch").toBe("alive");

		const pinch = (from: number, to: number) => page.evaluate(([f, t, n, cx, cy]) =>
			(window as any).scrollColumnAnchor.runTearPinch(f, t, n, cx, cy),
			[from, to, arm.steps, PANE.w / 2, PANE.h / 2] as const);
		const timed = async (label: string, run: Promise<unknown>) => {
			const began = Date.now();
			const outcome = await Promise.race([
				run.then(() => "returned" as const).catch((e: Error) => `threw: ${e.message}` as const),
				new Promise<"did not return">(resolve => setTimeout(() => resolve("did not return"), GESTURE_MS)),
			]);
			const ms = Date.now() - began;
			timings.push({ label, ms, outcome });
			return outcome;
		};

		const outReturned = await timed("pinch out 1 -> 0.3", pinch(1, 0.3));
		const afterOut = await probe("after pinch out to 0.3");

		const inReturned = await timed("pinch in 0.3 -> 1", pinch(0.3, 1));
		const afterIn = await probe("after pinch in to 1");

		const didNotConverge = warnings.filter(w => w.includes("Pinch geometry did not converge")).length;
		report.push({ arm: arm.name, steps: arm.steps, infiniteCanvas: arm.infiniteCanvas, outReturned, inReturned, timings, probes, errors, didNotConverge, warnings: warnings.slice(0, 5) });

		expect(errors, "no page errors during the gesture").toEqual([]);
		expect(afterOut.alive, `after the zoom-out the page answers within ${ALIVE_MS} ms`).toBe("alive");
		expect(inReturned, `the zoom-in pinch returned within ${GESTURE_MS} ms`).toBe("returned");
		expect(afterIn.alive, `after the zoom-in the page answers within ${ALIVE_MS} ms (this is the wedge Alan hits)`).toBe("alive");
		expect(afterIn.longestTaskMs, `longest single task across the gesture, ms (tasks seen: ${afterIn.tasks})`).toBeLessThan(1_000);
	} finally {
		await page.close();
	}
}, 180_000);
