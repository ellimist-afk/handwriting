import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";

let browser: Browser, script: string;

beforeAll(async () => {
	const built = await build({
		entryPoints: [fileURLToPath(new URL("./ribbonWidthFloorPage.ts", import.meta.url))],
		bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) },
	});
	script = built.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
});
afterAll(async () => { await browser?.close(); });

async function mounted() {
	const p = await browser.newPage({ viewport: { width: 700, height: 540 } });
	await p.setContent("<!doctype html><body></body>");
	await p.addStyleTag({ content: css });
	await p.addScriptTag({ content: script });
	return p;
}

it("the width floor is the pixel-identity at 100% (backing===dpr)", async () => {
	const p = await mounted();
	try {
		const res = await p.evaluate(() => (window as any).ribbonWidthFloorIdentity());
		expect(res.identical, `first differing byte at index ${res.firstDiffAt} of ${res.length}`).toBe(true);
	} finally { await p.close(); }
});

it("committed ink at 12.5% pinch reads back at least one device pixel wide (peak alpha >=128, count >0)", async () => {
	const p = await mounted();
	const errors: string[] = [];
	p.on("pageerror", e => errors.push(String(e)));
	try {
		const res = await p.evaluate(() => (window as any).ribbonWidthFloorRun());
		expect(errors, "page errors").toEqual([]);
		// eslint-disable-next-line no-console
		console.log("\n===== ribbon width floor =====");
		for (const key of ["at100Default", "at12_5Default", "at100Thin", "at12_5Thin"] as const) {
			const r = (res as any)[key];
			console.log(`${key.padEnd(14)} zoom=${r.zoomBefore} pressure=${r.pressure} backing=${r.backing} dpr=${r.dpr} strokes=${r.strokeCount} peakAlpha=${r.stats?.peakAlpha} countAtLeast128=${r.stats?.countAtLeast128} countAboveZero=${r.stats?.countAboveZero}`);
		}
		expect(res.at12_5Thin.stats.peakAlpha).toBeGreaterThanOrEqual(128);
		expect(res.at12_5Thin.stats.countAtLeast128).toBeGreaterThan(0);
		expect(res.at12_5Default.stats.peakAlpha).toBeGreaterThanOrEqual(128);
		expect(res.at12_5Default.stats.countAtLeast128).toBeGreaterThan(0);
	} finally { await p.close(); }
}, 60_000);

it("committedBacking does not move just because cssScale was mutated with no reallocation in between", async () => {
	const p = await mounted();
	const errors: string[] = [];
	p.on("pageerror", e => errors.push(String(e)));
	try {
		const res = await p.evaluate(() => (window as any).ribbonWidthFloorLockedCheck(0.05));
		expect(errors, "page errors").toEqual([]);
		expect(res.backingAfterMutation).toBe(res.backingBeforeMutation);
	} finally { await p.close(); }
}, 60_000);
