import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

declare const process: { env: Record<string, string | undefined> };
let browser: Browser, bundle: string;
const report: unknown[] = [];

const PAPER_PINCH = /src[\\/]inline[\\/]InkOverlayPaperPinch\.ts$/;
const FIRST_FRAME_FINISH = "\t\t\tif (this.overviewBuild) this.runOverviewPiece(true);\n";

beforeAll(async () => {
	const b = await build({
		entryPoints: [fileURLToPath(new URL("./scrollColumnAnchorPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./androidObsidianStub.ts", import.meta.url)) },
		plugins: process.env.HW_ZFH_PLANT_NO_PULL ? [{ name: "plant-no-first-frame-finish", setup(builder) {
			builder.onLoad({ filter: PAPER_PINCH }, args => {
				const text = readFileSync(args.path, "utf8").replace(/\r\n/g, "\n");
				if (text.split(FIRST_FRAME_FINISH).length !== 2) throw new Error("plant: the first-frame finish is not in InkOverlayPaperPinch.ts exactly once");
				return { loader: "ts", contents: text.replace(FIRST_FRAME_FINISH, "") };
			});
		} }] : [],
	});
	bundle = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);

afterAll(async () => {
	await browser?.close();
	if (process.env.HW_S93_HEAVY_REPORT) writeFileSync(process.env.HW_S93_HEAVY_REPORT, JSON.stringify(report, null, 1));
});

const PANE = { w: 945, h: 834 } as const;
const ALIVE_MS = 3_000;
const GESTURE_MS = 120_000;
const STEPS = 24;
const PICTURE_WAIT_MS = 60_000;

const ARMS = [
	{ name: "control, no seeded ink", strokes: 0, samples: 0, span: 0 },
	{ name: "light: 20 strokes x 500 samples over 30k px", strokes: 20, samples: 500, span: 30_000 },
	{ name: "heavy: 200 strokes x 2000 samples over 30k px", strokes: 200, samples: 2_000, span: 30_000 },
] as const;
const HEAVY = ARMS[2];

async function pinchOutThenIn(arm: typeof ARMS[number], when: "at rest" | "just opened") {
	const atRest = when === "at rest";
	const page = await browser.newPage({ viewport: { width: PANE.w, height: PANE.h }, deviceScaleFactor: 2 });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(e.message));
	const warnings: string[] = [];
	page.on("console", m => { if (m.type() === "warning" || m.type() === "error") warnings.push(m.text()); });

	const alive = async () => await Promise.race([
		page.evaluate(() => 1).then(() => "alive" as const).catch(() => "closed" as const),
		new Promise<"wedged">(resolve => setTimeout(() => resolve("wedged"), ALIVE_MS)),
	]);
	const tape = async () => await page.evaluate(() => (window as any).__s93tasks as number[]).catch(() => [] as number[]);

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
		await page.evaluate(() => (window as any).scrollColumnAnchor.setScrollExpansionEnabled(true));

		const seed = arm.strokes === 0 ? null : await page.evaluate(([n, s, span]) =>
			(window as any).scrollColumnAnchor.runTearSeedExtentInk(n, s, span),
			[arm.strokes, arm.samples, arm.span] as const);

		const mounted = await page.evaluate(() => (window as any).scrollColumnAnchor.runTearRead());
		expect(await alive(), "premise: the page answers before any pinch").toBe("alive");
		expect(mounted.strokes, `premise: the note carries the seeded strokes (+1 template)`)
			.toBe(arm.strokes === 0 ? 0 : arm.strokes + 1);

		const picture = atRest ? await page.evaluate(ms => (window as any).scrollColumnAnchor.runTearPictureAtRest(ms), PICTURE_WAIT_MS) : null;
		if (picture) expect(picture.ready, `premise: the note's zoom-out picture is built before the pinch ${JSON.stringify(picture)}`).toBe(true);
		const open = atRest ? null : await page.evaluate(([ms, ask]) => (window as any).scrollColumnAnchor.runTearOpenPaint(ms, ask),
			[PICTURE_WAIT_MS, !process.env.HW_ZFH_PLANT_NO_OPEN_PAINT] as const);
		if (open) expect(open.queued, `premise: the open's whole repaint has run ${JSON.stringify(open)}`).toBe(false);

		await page.evaluate(() => { (window as any).__s93tasks = []; });
		const pictureAtPinch = atRest ? null : await page.evaluate(() => (window as any).scrollColumnAnchor.runTearWatchFirstHold());

		const run = async (label: string, from: number, to: number) => {
			const began = Date.now();
			const outcome = await Promise.race([
				page.evaluate(([f, t, steps, cx, cy]) => (window as any).scrollColumnAnchor.runTearPinchCounted(f, t, steps, cx, cy),
					[from, to, STEPS, PANE.w / 2, PANE.h / 2] as const)
					.then(r => ({ kind: "returned" as const, ...(r as Record<string, unknown>) }))
					.catch((e: Error) => ({ kind: `threw: ${e.message}` as const })),
				new Promise<{ kind: "did not return" }>(resolve => setTimeout(() => resolve({ kind: "did not return" }), GESTURE_MS)),
			]);
			return { label, wallMs: Date.now() - began, ...outcome };
		};

		const out = await run("pinch out 1 -> 0.3", 1, 0.3);
		const aliveAfterOut = await alive();
		const back = await run("pinch in 0.3 -> 1", 0.3, 1);
		const aliveAfterIn = await alive();
		const firstHold = atRest ? null : await page.evaluate(() => (window as any).scrollColumnAnchor.runTearFirstHold());

		const tasks = await tape();
		const longest = tasks.length ? Math.round(Math.max(...tasks)) : 0;
		const commitRows = [...((out as any).commits ?? []), ...((back as any).commits ?? [])] as { ms: number; intersecting: number; delta: Record<string, number> }[];
		const moveRows = [...((out as any).moves ?? []), ...((back as any).moves ?? [])] as { i: number; ms: number; delta: Record<string, number> }[];
		const worstMove = moveRows.reduce<typeof moveRows[number] | null>((w, r) => (w === null || r.ms > w.ms ? r : w), null);
		const moveTotals = moveRows.reduce((acc, r) => { for (const k of Object.keys(r.delta)) acc[k] = (acc[k] ?? 0) + r.delta[k]!; return acc; }, {} as Record<string, number>);
		const worstCommit = commitRows.reduce<typeof commitRows[number] | null>((w, r) => (w === null || r.ms > w.ms ? r : w), null);
		const didNotConverge = warnings.filter(w => w.includes("Pinch geometry did not converge")).length;
		report.push({ arm: arm.name, when, picture, open, pictureAtPinch, firstHold, seed, steps: STEPS, out, back, aliveAfterOut, aliveAfterIn, longest, tasks: tasks.length, worstCommit, commits: commitRows.length, phases: { out: { endPinchMs: (out as any).endPinchMs, endPinchDelta: (out as any).endPinchDelta, settleMs: (out as any).settleMs, settleDelta: (out as any).settleDelta }, back: { endPinchMs: (back as any).endPinchMs, endPinchDelta: (back as any).endPinchDelta, settleMs: (back as any).settleMs, settleDelta: (back as any).settleDelta } }, worstMove, moveTotals, moveMsTotal: Math.round(moveRows.reduce((a, r) => a + r.ms, 0)), didNotConverge, errors, warnings: warnings.slice(0, 5) });

		expect(errors, "no page errors during the gesture").toEqual([]);
		expect(aliveAfterOut, `after the zoom-out the page answers within ${ALIVE_MS} ms`).toBe("alive");
		expect(aliveAfterIn, `after the zoom-in the page answers within ${ALIVE_MS} ms (this is the wedge Alan hits)`).toBe("alive");
		const closesInGesture = ((out as any).totals?.closePath ?? 0) + ((back as any).totals?.closePath ?? 0);
		expect(worstCommit?.delta.closePath ?? 0, "no closePath inside the pinch commit").toBe(0);
		expect(closesInGesture, "no closePath anywhere in the gesture, commit or settle").toBe(0);
		return { longest, tasks: tasks.length, worstCommit, worstMove, open, pictureAtPinch, firstHold };
	} finally {
		await page.close();
	}
}

for (const arm of ARMS) it(`pinch out then in, ${arm.name}: the page keeps answering`, async () => {
	const { longest, worstCommit } = await pinchOutThenIn(arm, "at rest");
	expect(longest, `longest single task, ms, with ${arm.strokes} seeded strokes (worst commit: ${worstCommit ? `${worstCommit.ms} ms, ${worstCommit.delta.closePath} closePath, ${worstCommit.intersecting} strokes in camera` : "none recorded"})`)
		.toBeLessThan(600);
}, 600_000);

it(`heavy note, pinch before its picture is ready: every stroke shows on the first zoom-out frame (${HEAVY.name})`, async () => {
	const { longest, tasks, worstMove, open, pictureAtPinch, firstHold } = await pinchOutThenIn(HEAVY, "just opened");
	// eslint-disable-next-line no-console
	console.log(`HEAVY NOTE, PINCH BEFORE ITS PICTURE IS READY: longest task ${longest} ms, ${tasks} long tasks, worst move ${worstMove ? `${worstMove.ms} ms (move ${worstMove.i})` : "none"}`, JSON.stringify({ open, pictureAtPinch, firstHold }));
	expect(firstHold, "premise: the first preview frame tried to hold a picture up").not.toBe(null);
	expect(firstHold.zoomOut, "premise: the first preview frame is a zoom out").toBe(true);
	expect.soft(pictureAtPinch?.ready, `premise: the picture is not ready when the pinch starts ${JSON.stringify(pictureAtPinch)}`).toBe(false);
	expect.soft(pictureAtPinch?.building, `premise: the picture's idle build is under way when the pinch starts ${JSON.stringify({ open, pictureAtPinch })}`).not.toBe(null);
	expect.soft(firstHold.committedShown, `the pane's committed canvas is shown on the first zoom-out frame ${JSON.stringify(firstHold)}`).toBe(true);
	expect.soft([firstHold.painted, firstHold.paintedPath], `the committed canvas was last painted whole with every stroke in the store ${JSON.stringify(firstHold)}`)
		.toEqual([firstHold.store, true]);
	expect.soft(firstHold.up, `the first zoom-out frame holds a picture up ${JSON.stringify(firstHold)}`).toBe(true);
	expect.soft([firstHold.count, firstHold.generation], `the picture on that frame holds every stroke, at the store's generation ${JSON.stringify(firstHold)}`)
		.toEqual([firstHold.strokes, firstHold.storeGeneration]);
}, 600_000);
