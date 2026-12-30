import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ToolbarCorner } from "../../src/inline/ToolbarCorner";
import { BOX_SIZING_RESET, launch, stylesCss } from "./harness";

const here = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));
const BLUE = "rgb(8, 109, 221)", ACCENT = "rgb(123, 108, 217)";
const WORDS = "Update available for Handwriting. -alan";
const HOST_CSS = `${BOX_SIZING_RESET}
:root { --color-blue:${BLUE}; --interactive-accent:${ACCENT}; --background-modifier-border:#dcddde; --background-secondary:#f2f3f5; --text-normal:#1f1f1f; --text-muted:#6a6a6a; }
body { margin:0; font:16px Arial, sans-serif; }
.notice-container { position:fixed; top:60px; right:12px; }
.modal { position:fixed; inset:40px 20px; background:#fff; display:flex; }
.vertical-tab-content { flex:1; overflow:auto; }
.setting-item { padding:14px 0; position:relative; }
.setting-group .setting-item:not(.setting-item-heading) { border:none; background-color:transparent; border-radius:0; margin-bottom:0; }
.setting-group .setting-item:not(.setting-item-heading):before { content:""; position:absolute; top:-1px; left:0; right:0; border-top:1px solid var(--background-modifier-border); }
.setting-group .setting-item:not(.setting-item-heading):first-child:before { content:none; }`;

let browser: Browser;
let script = "";
beforeAll(async () => {
	browser = await launch();
	const out = await build({
		entryPoints: [here("./updateDotPage.ts")],
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
		alias: { obsidian: here("./updateDotObsidian.ts") },
	});
	script = out.outputFiles[0]!.text;
});
afterAll(async () => {
	await browser?.close();
});

const NEWER = { "manifest.json": { id: "handwriting", version: "1.7.0", minAppVersion: "1.12.3" } };

async function open(size: { width: number; height: number }, corner: ToolbarCorner = "top-right", files: Record<string, unknown> = NEWER, reducedMotion: "reduce" | "no-preference" = "no-preference"): Promise<Page> {
	const page = await browser.newPage({ viewport: size, reducedMotion });
	await page.setContent("<!doctype html><meta charset=utf-8><title>update dot</title>");
	await page.addStyleTag({ content: HOST_CSS });
	await page.addStyleTag({ content: stylesCss() });
	await page.addScriptTag({ content: script });
	await page.evaluate(([at, answers]) => {
		window.__files = answers;
		window.__dot.mount(at);
		window.__dot.start();
	}, [corner, files] as const);
	await page.waitForTimeout(100);
	return page;
}
const look = (page: Page) => page.evaluate(() => window.__dot.look());
const middle = (b: { left: number; top: number; right: number; bottom: number }): [number, number] => [(b.left + b.right) / 2, (b.top + b.bottom) / 2];
const GRIP = "handwriting-tools-grip";

const COMPUTER = { width: 1200, height: 800 }, PHONE = { width: 390, height: 800 }, SMALL_PHONE = { width: 320, height: 640 };

describe("one dot, on the left", () => {
	it.each([["a computer", COMPUTER], ["a phone", PHONE], ["a small phone", SMALL_PHONE]] as const)("on %s it is blue and steady for an update, the recording dot while recording, and blue again after", async (_name, size) => {
		const page = await open(size);
		try {
			const check = async (when: string, colour: string, pulse: string): Promise<void> => {
				const now = await look(page);
				expect([now.elements, now.shown, now.after, now.colour, now.pulse], when).toEqual([1, 1, GRIP, colour, pulse]);
				expect(now.dot!.left, when).toBeGreaterThanOrEqual(now.grip.right);
				for (const b of now.buttons) if (b.top < now.dot!.bottom) expect(b.left, when).toBeGreaterThanOrEqual(now.dot!.right);
				expect(now.strip.left, when).toBeGreaterThanOrEqual(0);
				expect(now.strip.right, when).toBeLessThanOrEqual(size.width);
			};
			await check("update", BLUE, "none");
			expect((await look(page)).name).toBe(WORDS);
			await page.evaluate(() => window.__dot.record(true));
			await check("update and recording", ACCENT, "handwriting-recording-pulse");
			expect((await look(page)).name).toContain("records how your pen behaves");
			await page.evaluate(() => window.__dot.record(false));
			await check("recording over", BLUE, "none");
		} finally {
			await page.close();
		}
	}, 60_000);

	it("stays right after the grip when More opens and closes, when the pane narrows, and from row to column and back", async () => {
		const page = await open(PHONE);
		try {
			const steps: [string, () => Promise<unknown>][] = [
				["More open", () => page.evaluate(() => window.__dot.more(true))],
				["More closed", () => page.evaluate(() => window.__dot.more(false))],
				["narrow", () => page.setViewportSize({ width: 320, height: 800 })],
				["wide", () => page.setViewportSize(COMPUTER)],
				["left column", () => page.evaluate(() => window.__dot.corner("left-edge"))],
				["right column", () => page.evaluate(() => window.__dot.corner("right-edge"))],
				["low column, two wide", () => page.setViewportSize({ width: 1200, height: 420 })],
				["row again", () => page.evaluate(() => window.__dot.corner("top-left"))],
			];
			for (const [name, go] of steps) {
				await go();
				await page.waitForTimeout(100);
				const now = await look(page);
				expect([now.elements, now.shown, now.after, now.colour], name).toEqual([1, 1, GRIP, BLUE]);
				if (name.endsWith("t column")) {
					expect(now.dot!.top, name).toBeGreaterThanOrEqual(now.grip.bottom);
					for (const b of now.buttons) expect(b.top, name).toBeGreaterThanOrEqual(now.dot!.bottom);
				}
			}
		} finally {
			await page.close();
		}
	}, 60_000);

	it("no update: no dot. The folded strip and the strip measured in the options box show none either", async () => {
		const none = await open(COMPUTER, "top-right", { "manifest.json": { id: "handwriting", version: "1.6.0", minAppVersion: "1.12.3" } });
		try {
			const now = await look(none);
			expect([now.update, now.elements, now.shown]).toEqual([null, 1, 0]);
			expect(await none.evaluate(() => window.__asked)).toEqual(["https://raw.githubusercontent.com/ellimist-afk/handwriting/master/manifest.json"]);
		} finally {
			await none.close();
		}
		const page = await open(PHONE);
		try {
			await page.evaluate(() => window.__dot.fold(true));
			expect((await look(page)).shown).toBe(0);
			await page.evaluate(() => window.__dot.fold(false));
			await page.waitForTimeout(100);
			const back = await look(page);
			expect([back.shown, back.after]).toEqual([1, GRIP]);
			expect(back.strip.right).toBeLessThanOrEqual(PHONE.width);
			expect(await page.evaluate(() => window.__dot.preview())).toBe(0);
		} finally {
			await page.close();
		}
	}, 60_000);
});

describe("a tap and a hold", () => {
	it.each([["a computer", COMPUTER], ["a phone", PHONE], ["a small phone", SMALL_PHONE]] as const)("on %s: a tap says the words, a hold opens the options with the row in sight, and its switch takes the dot off", async (_name, size) => {
		const page = await open(size);
		try {
			const start = await look(page);
			expect(start.dot!.bottom - start.dot!.top, "pressed over the strip's whole height").toBeGreaterThanOrEqual(30);
			await page.mouse.click(...middle(start.dot!));
			expect((await look(page)).notices).toEqual([WORDS]);
			expect(await page.locator(".modal").count()).toBe(0);
			await page.mouse.down();
			await page.waitForTimeout(700);
			await page.mouse.up();
			const row = page.locator(".handwriting-update-row");
			expect(await page.locator(".modal").count()).toBe(1);
			const [r, w] = [(await row.boundingBox())!, (await page.locator(".vertical-tab-content").boundingBox())!];
			expect(r.y).toBeGreaterThanOrEqual(w.y);
			expect(r.y + r.height).toBeLessThanOrEqual(w.y + w.height);
			expect(await page.locator(".vertical-tab-content").evaluate((el) => el.scrollTop), "it scrolled there").toBeGreaterThan(100);
			expect((await look(page)).notices, "a hold says nothing more").toEqual([WORDS]);
			await row.locator(".checkbox-container").click();
			const off = await look(page);
			expect([off.update, off.shown]).toEqual([null, 0]);
			expect(off.ran).toEqual([]);
		} finally {
			await page.close();
		}
	}, 60_000);

	const hold = async (page: Page): Promise<void> => {
		await page.mouse.move(...middle((await look(page)).dot!));
		await page.mouse.down();
		await page.waitForTimeout(700);
		await page.mouse.up();
	};
	const shut = (page: Page) => page.evaluate(() => document.querySelector(".modal")!.remove());

	it("the hold sweeps the row once in gold, the row keeps its box, and every hold sweeps again; opened by hand nothing runs", async () => {
		const page = await open(COMPUTER);
		try {
			for (const round of ["first", "second"]) {
				await hold(page);
				await page.waitForTimeout(1500);
				const seen = await page.evaluate(() => window.__dot.frames());
				const runs = seen.filter((f, i) => f.swept && !seen[i - 1]?.swept).length;
				expect(runs, `${round}: one sweep`).toBe(1);
				expect(seen.at(-1)!.swept, `${round}: gone after`).toBe(false);
				expect(seen.filter((f) => f.swept).every((f) => f.name === "handwriting-update-sweep"), round).toBe(true);
				expect(seen.filter((f) => f.swept).length, `${round}: about 0.9 s of frames`).toBeGreaterThan(10);
				expect(new Set(seen.map((f) => f.box)).size, `${round}: the row's box before, during and after`).toBe(1);
				await shut(page);
			}
			await page.evaluate(() => window.__dot.gear());
			await page.locator(".handwriting-update-row").scrollIntoViewIfNeeded();
			await page.waitForTimeout(500);
			const byHand = await page.evaluate(() => window.__dot.frames());
			expect(byHand.length).toBeGreaterThan(5);
			expect(byHand.filter((f) => f.swept)).toEqual([]);
		} finally {
			await page.close();
		}
	}, 60_000);

	it("the switch takes a press while the sweep runs, and leaving the options in the middle leaves nothing behind", async () => {
		const page = await open(COMPUTER);
		try {
			await hold(page);
			await page.waitForFunction(() => document.querySelector(".is-swept") !== null);
			const row = await page.locator(".handwriting-update-row").elementHandle();
			const [x, y] = await page.locator(".handwriting-update-row .checkbox-container").evaluate((el) => {
				const r = el.getBoundingClientRect();
				return [r.left + r.width / 2, r.top + r.height / 2] as const;
			});
			await page.mouse.click(x, y);
			expect([await row!.evaluate((el) => el.classList.contains("is-swept")), (await look(page)).update], "pressed under the band").toEqual([true, null]);
			await shut(page);
			await page.waitForTimeout(200);
			expect(await row!.evaluate((el) => [el.isConnected, el.classList.contains("is-swept")])).toEqual([false, false]);
		} finally {
			await page.close();
		}
	}, 60_000);

	it("with reduced motion no band moves: the row is tinted and the tint fades", async () => {
		const page = await open(COMPUTER, "top-right", NEWER, "reduce");
		try {
			await hold(page);
			await page.waitForFunction(() => document.querySelector(".is-swept") !== null);
			const [runs, image, tint] = await page.locator(".handwriting-update-row").evaluate((el) => {
				const [run] = el.getAnimations();
				run!.pause();
				run!.currentTime = 0;
				const s = getComputedStyle(el);
				const seen = [(run as CSSAnimation).animationName, s.backgroundImage, s.backgroundColor];
				run!.play();
				return seen;
			});
			expect([runs, image, tint]).toEqual(["handwriting-update-fade", "none", "rgba(240, 180, 20, 0.3)"]);
			await page.waitForTimeout(1300);
			expect(await page.locator(".is-swept").count()).toBe(0);
		} finally {
			await page.close();
		}
	}, 60_000);

	it("while recording a tap says nothing and a hold stops the recording", async () => {
		const page = await open(COMPUTER);
		try {
			await page.evaluate(() => window.__dot.record(true));
			await page.mouse.click(...middle((await look(page)).dot!));
			expect(await look(page)).toMatchObject({ notices: [], ran: [] });
			await page.mouse.down();
			await page.waitForTimeout(700);
			await page.mouse.up();
			expect(await look(page)).toMatchObject({ notices: [], ran: ["handwriting:toggle-diagnostics"] });
			expect(await page.locator(".modal").count()).toBe(0);
		} finally {
			await page.close();
		}
	}, 60_000);
});
