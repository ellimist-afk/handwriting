/**
 * Real Chromium: at rest the text under the ink takes the hit test; a pen press hands it to the ink layer until
 * the lift; a plain mouse never does, and a mouse click at rest lands on the text. Page: scrollColumnAnchorPage.ts.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import { penMove, penPress, penRelease } from "./cdpPen";

declare const process: { env: Record<string, string | undefined> };
const root = fileURLToPath(new URL("../../", import.meta.url));
let browser: Browser, bundle: string;
const report: Record<string, unknown> = {};

beforeAll(async () => {
	browser = await chromium.launch({ headless: true });
	bundle = (await build({
		entryPoints: [root + "test/render/scrollColumnAnchorPage.ts"], bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: root + "test/render/iphoneObsidianStub.ts" },
	})).outputFiles[0]!.text;
}, 180_000);

afterAll(async () => {
	await browser?.close();
	if (process.env.HW_INK_LAYER_HIT_REPORT) writeFileSync(process.env.HW_INK_LAYER_HIT_REPORT, JSON.stringify(report, null, 1));
});

const PANE = { w: 945, h: 834, dpr: 2 };

type Hit = { layerPe: string; inLayer: boolean; inContent: boolean; tag: string; cls: string };

async function open(): Promise<{ page: Page; cdp: CDPSession; x: number; y: number }> {
	const page = await browser.newPage({ viewport: { width: PANE.w, height: PANE.h }, deviceScaleFactor: PANE.dpr });
	await page.addScriptTag({ content: bundle });
	await page.evaluate((pane) => (window as never as { scrollColumnAnchor: { runTearMount(a: unknown, b: unknown, c: unknown, d: unknown, e: unknown): Promise<unknown> } }).scrollColumnAnchor.runTearMount(1, 0, pane, true, { fx: 0.5, fy: 0.5 }), { w: PANE.w, h: PANE.h });
	const at = await page.evaluate(() => {
		// A text line near the middle of the viewport, wholly on screen.
		const lines = [...document.querySelectorAll(".cm-content .cm-line")].filter((l) => {
			const b = l.getBoundingClientRect();
			return (l.textContent ?? "").trim() !== "" && b.width > 20 && b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight;
		});
		lines.sort((a, b) => Math.abs(a.getBoundingClientRect().top - innerHeight / 2) - Math.abs(b.getBoundingClientRect().top - innerHeight / 2));
		if (!lines[0]) return { x: -1, y: -1, vw: innerWidth, vh: innerHeight };
		const r = lines[0].getBoundingClientRect();
		const w = window as never as { hwHitTargets: string[] };
		w.hwHitTargets = [];
		for (const type of ["pointerdown", "click"]) {
			window.addEventListener(type, (e) => {
				const t = e.target as Element | null;
				w.hwHitTargets.push(`${type}:${t?.closest(".handwriting-ink-layer") ? "layer" : t?.closest(".cm-content") ? "content" : (t?.className || t?.tagName || "none")}`);
			}, true);
		}
		return { x: Math.round(r.left + Math.min(10, r.width / 4)), y: Math.round(r.top + r.height / 2), vw: innerWidth, vh: innerHeight };
	});
	expect(at.x > 0 && at.x < at.vw && at.y > 0 && at.y < at.vh, `premise: the text point ${at.x},${at.y} is inside the ${at.vw}x${at.vh} viewport`).toBe(true);
	const cdp = await page.context().newCDPSession(page);
	return { page, cdp, x: at.x, y: at.y };
}

const hit = (page: Page, x: number, y: number): Promise<Hit> =>
	page.evaluate(([px, py]) => {
		const layer = document.querySelector(".handwriting-ink-layer") as HTMLElement;
		const t = document.elementFromPoint(px, py);
		return {
			layerPe: getComputedStyle(layer).pointerEvents,
			inLayer: !!t?.closest(".handwriting-ink-layer"),
			inContent: !!t?.closest(".cm-content"),
			tag: t?.tagName ?? "none",
			cls: typeof t?.className === "string" ? t.className : "",
		};
	}, [x, y] as const);

const frames = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

async function teardown(page: Page): Promise<void> {
	await page.evaluate(() => (window as never as { scrollColumnAnchor: { runTearTeardown(): void } }).scrollColumnAnchor.runTearTeardown());
	await page.close();
}

it("a pen press hands the hit test to the ink layer; the lift gives it back to the text", async () => {
	const { page, cdp, x, y } = await open();
	try {
		const rest = await hit(page, x, y);
		await penPress(cdp, x, y, { pressure: 0.6 });
		await frames(page);
		const down = await hit(page, x, y);
		await penMove(cdp, x + 12, y, { pressure: 0.6 });
		await frames(page);
		const moved = await hit(page, x, y);
		await penRelease(cdp, x + 12, y);
		await frames(page);
		const after = await hit(page, x, y);
		report.pen = { at: { x, y }, rest, down, moved, after };
		expect(rest.layerPe).toBe("none");
		expect(rest.inContent, `at rest the point hit ${rest.tag}.${rest.cls}`).toBe(true);
		expect(down.layerPe, "the layer took no hit test under a live pen").toBe("auto");
		expect(down.inLayer, `mid-stroke the point hit ${down.tag}.${down.cls}`).toBe(true);
		expect(moved.inLayer).toBe(true);
		expect(after.layerPe).toBe("none");
		expect(after.inContent, `after the lift the point hit ${after.tag}.${after.cls}`).toBe(true);
	} finally {
		await teardown(page);
	}
});

it("a plain mouse press and drag never hands it to the layer; a mouse click at rest lands on the text", async () => {
	const { page, cdp, x, y } = await open();
	try {
		await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x - 20, y, button: "none", buttons: 0 });
		await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
		await frames(page);
		const down = await hit(page, x, y);
		await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x + 12, y, button: "left", buttons: 1 });
		await frames(page);
		const moved = await hit(page, x, y);
		await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: x + 12, y, button: "left", buttons: 0, clickCount: 1 });
		await frames(page);
		await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
		await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
		await frames(page);
		const targets = await page.evaluate(() => (window as never as { hwHitTargets: string[] }).hwHitTargets);
		report.mouse = { at: { x, y }, down, moved, targets };
		expect(down.layerPe).toBe("none");
		expect(moved.layerPe).toBe("none");
		expect(down.inContent).toBe(true);
		expect(targets.length, "premise: the mouse events reached the window").toBeGreaterThan(0);
		expect(targets.every((t) => t.endsWith(":content")), targets.join(" ")).toBe(true);
	} finally {
		await teardown(page);
	}
});
