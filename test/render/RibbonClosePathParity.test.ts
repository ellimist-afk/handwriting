import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";
import { chromium, type Browser } from "playwright";

declare const process: { env: Record<string, string | undefined> };
let browser: Browser, bundle: string;
const report: unknown[] = [];

beforeAll(async () => {
	const b = await build({
		entryPoints: [fileURLToPath(new URL("./ribbonClosePathPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
	});
	bundle = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);

afterAll(async () => {
	await browser?.close();
	if (process.env.HW_S93_PARITY_REPORT) writeFileSync(process.env.HW_S93_PARITY_REPORT, JSON.stringify(report, null, 1));
});

const ARMS = [
	{ samples: 400, perSegment: false },
	{ samples: 400, perSegment: true },
	{ samples: 40, perSegment: true },
] as const;

for (const arm of ARMS) it(`a closePath per quad changes no pixel: ${arm.samples} samples, perSegment ${arm.perSegment}`, async () => {
	const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(e.message));
	try {
		await page.addScriptTag({ content: bundle });
		const r = await page.evaluate(([samples, perSegment]) => (window as any).ribbonClosePath.run(samples, perSegment),
			[arm.samples, arm.perSegment] as const);
		report.push({ kind: "parity", ...r, errors });

		expect(errors, "no page errors while painting").toEqual([]);
		expect(r.inkedPixels, "premise: the stroke actually painted something").toBeGreaterThan(1_000);
		expect(r.counts.lineTo, "premise: the painter emitted a multi-quad path").toBeGreaterThan(30);

		expect(r.plantedVsClosedBytes, "a single vertex moved by 1 px changes the raster").toBeGreaterThan(0);

		expect(r.openVsClosedBytes, `bytes differing between the path closed per quad and the same path with no closes (${r.counts.moveTo} subpaths, ${r.counts.lineTo} lineTo, ${r.counts.arc} arcs)`).toBe(0);
		expect(r.openHash, "and the same by hash").toBe(r.closedHash);
	} finally {
		await page.close();
	}
}, 300_000);

it("what a closePath per quad costs, measured on the painter's own stream", async () => {
	const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
	try {
		await page.addScriptTag({ content: bundle });
		const rows = [];
		for (const arm of ARMS) {
			rows.push(await page.evaluate(([samples, perSegment, reps]) => (window as any).ribbonClosePath.cost(samples, perSegment, reps),
				[arm.samples, arm.perSegment, 20] as const));
		}
		report.push({ kind: "cost", rows });
		const worst = rows.reduce((w: any, r: any) => (r.deltaMs > w.deltaMs ? r : w), rows[0] as any);
		expect(worst.deltaMs, `closing every subpath costs this much more per replay (${JSON.stringify(rows.map((r: any) => ({ samples: r.samples, perSegment: r.perSegment, closedMs: r.closedMs, openMs: r.openMs, usPerClose: r.usPerClose })))})`).toBeGreaterThan(0);
	} finally {
		await page.close();
	}
}, 300_000);
