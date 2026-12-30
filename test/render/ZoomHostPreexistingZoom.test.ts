import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";

const root = fileURLToPath(new URL("../../", import.meta.url));
let browser: Browser, bundle: string;

beforeAll(async () => {
	browser = await chromium.launch({ headless: true });
	bundle = (await build({
		entryPoints: [root + "test/render/scrollColumnAnchorPage.ts"], bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: root + "test/render/androidObsidianStub.ts" },
	})).outputFiles[0]!.text;
}, 180_000);

afterAll(async () => {
	await browser?.close();
});

const PANE = { w: 945, h: 834, dpr: 2 };
const THEME_ZOOM = 1.25;
const K = 0.1;

async function arm(forceTransform: boolean, themeZoom: boolean, k: number = K, blocked = false) {
	const page = await browser.newPage({ viewport: { width: PANE.w, height: PANE.h }, deviceScaleFactor: PANE.dpr });
	try {
		if (forceTransform) {
			await page.evaluate(() => {
				const real = CSS.supports.bind(CSS);
				(CSS as unknown as { supports: typeof CSS.supports }).supports = (...a: Parameters<typeof CSS.supports>) => (typeof a[0] === "string" && a[0] === "zoom" ? false : real(...a));
			});
		}
		if (themeZoom) await page.addStyleTag({ content: blocked ? `.cm-editor{zoom:1 !important}` : `.cm-editor{zoom:${THEME_ZOOM}}` });
		if (blocked) await page.evaluate((factor) => {
			const stamp = (): boolean => {
				const el = document.querySelector(".cm-editor") as HTMLElement | null;
				if (!el) return false;
				el.style.setProperty("zoom", String(factor), "important");
				return true;
			};
			const observer = new MutationObserver(() => { if (stamp()) observer.disconnect(); });
			if (!stamp()) observer.observe(document.documentElement, { subtree: true, childList: true });
		}, THEME_ZOOM);
		await page.addScriptTag({ content: bundle });
		await page.evaluate(([kk, pane]) => (window as never as { scrollColumnAnchor: { runTearMount(a: unknown, b: unknown, c: unknown, d: unknown, e: unknown): Promise<Record<string, unknown>> } }).scrollColumnAnchor.runTearMount(kk, 0, pane, true, { fx: 0.5, fy: 0.5 }), [k, { w: PANE.w, h: PANE.h }] as const);
		const read = await page.evaluate(() => {
			const api = (window as never as { scrollColumnAnchor: { runTearRead(): { cssScale: number } } }).scrollColumnAnchor;
			const cssScale = api.runTearRead().cssScale;
			const host = (document.querySelector(".handwriting-note-viewport") ?? document.querySelector(".cm-editor")) as HTMLElement | null;
			const pane = document.querySelector(".markdown-source-view") as HTMLElement | null;
			const cs = host ? getComputedStyle(host) : null;
			return {
				cssScale,
				hostRectWidth: host ? host.getBoundingClientRect().width : null,
				paneRectWidth: pane ? pane.getBoundingClientRect().width : null,
				zoom: cs ? cs.zoom : null,
				transform: cs ? cs.transform : null,
				styleWidth: host ? host.style.width : null,
				computedWidth: cs ? cs.width : null,
				inlineZoom: host ? host.style.getPropertyValue("zoom") : null,
				inlinePriority: host ? host.style.getPropertyPriority("zoom") : null,
				owned: host ? host.classList.contains("handwriting-note-viewport") : null,
			};
		});
		await page.evaluate(() => (window as never as { scrollColumnAnchor: { runTearTeardown(): void } }).scrollColumnAnchor.runTearTeardown());
		return read;
	} finally {
		await page.close();
	}
}

type Arm = Awaited<ReturnType<typeof arm>>;

function assertArm(label: string, a: Arm, expectedScale: number, naturalWidth: number, forceTransform: boolean): void {
	if (forceTransform) {
		expect(a.zoom, `${label}: forced-transform arm's host carries no zoom the overlay wrote`).not.toBe(String(expectedScale));
		expect(a.transform, `${label}: forced-transform arm's host carries a scale transform`).not.toBe("none");
	} else {
		expect(a.transform, `${label}: zoom arm's host carries no scale transform`).toBe("none");
		expect(a.zoom, `${label}: zoom arm's host actually carries a zoom`).not.toBe("1");
	}
	expect(a.owned, `${label}: the viewport owns the host`).toBe(true);
	expect(Math.abs(a.cssScale - expectedScale), `${label}: the camera's own scale (read ${a.cssScale}, want ${expectedScale})`).toBeLessThan(0.002);
	expect(Math.abs((a.hostRectWidth ?? NaN) - naturalWidth), `${label}: the host's screen box survives the takeover (read ${a.hostRectWidth}, natural ${naturalWidth})`).toBeLessThan(1);
}

async function cell(label: string, themeZoom: boolean): Promise<void> {
	const natural: Arm = await arm(false, themeZoom, 1);
	const zoomArm: Arm = await arm(false, themeZoom);
	const transformArm: Arm = await arm(true, themeZoom);
	// eslint-disable-next-line no-console
	console.log(`ZHPZ ${label} k=${K} natural=${JSON.stringify(natural)} zoomArm=${JSON.stringify(zoomArm)} transformArm=${JSON.stringify(transformArm)}`);
	const factor = themeZoom ? THEME_ZOOM : 1;
	expect(Number.parseFloat(natural.zoom ?? "NaN"), `${label}: the host's own zoom before any takeover`).toBeCloseTo(factor, 12);
	expect(natural.owned, `${label}: k 1 leaves the viewport untaken`).toBe(false);
	const naturalWidth = natural.hostRectWidth!;
	const effective = factor * K;
	assertArm(`${label}, zoom path`, zoomArm, effective, naturalWidth, false);
	assertArm(`${label}, transform path`, transformArm, effective, naturalWidth, true);
	expect(Number.parseFloat(zoomArm.zoom ?? "NaN"), `${label}: the written zoom is baseZoom * k`).toBeCloseTo(effective, 6);
}

it(`a theme zoom on the host composes with the requested camera scale on both write paths`, async () => {
	await cell("theme zoom", true);
}, 240_000);

it(`the same mount with no theme zoom is unchanged on both write paths`, async () => {
	await cell("no theme zoom", false);
}, 240_000);

it(`an inline zoom the host carried is put back when a stylesheet blocks the write`, async () => {
	const natural: Arm = await arm(false, true, 1, true);
	const zoomArm: Arm = await arm(false, true, K, true);
	const transformArm: Arm = await arm(true, true, K, true);
	// eslint-disable-next-line no-console
	console.log(`ZHPZ blocked k=${K} natural=${JSON.stringify(natural)} zoomArm=${JSON.stringify(zoomArm)} transformArm=${JSON.stringify(transformArm)}`);
	expect(natural.inlineZoom, "the inline stamp is on the host").toBe(String(THEME_ZOOM));
	expect(natural.inlinePriority, "with the priority that beats the sheet").toBe("important");
	expect(Number.parseFloat(natural.zoom ?? "NaN"), "the host's own computed zoom before any takeover").toBeCloseTo(THEME_ZOOM, 12);
	expect(natural.owned, "k 1 leaves the viewport untaken").toBe(false);
	const naturalWidth = natural.hostRectWidth!;
	const effective = THEME_ZOOM * K;
	assertArm("blocked, zoom path", zoomArm, effective, naturalWidth, false);
	assertArm("blocked, transform path", transformArm, effective, naturalWidth, true);
	expect(Number.parseFloat(zoomArm.zoom ?? "NaN"), `zoom path: the written zoom is baseZoom * k (read ${zoomArm.zoom})`).toBeCloseTo(effective, 6);
	expect(zoomArm.inlinePriority, "zoom path: the product inherited the inline priority").toBe("important");
	expect(Number.parseFloat(transformArm.zoom ?? "NaN"), `transform path: the host kept its own factor (read ${transformArm.zoom})`).toBeCloseTo(THEME_ZOOM, 6);
	expect(transformArm.inlineZoom, "transform path: the host's own inline declaration is back").toBe(String(THEME_ZOOM));
	expect(transformArm.inlinePriority, "transform path: with its priority").toBe("important");
}, 240_000);
