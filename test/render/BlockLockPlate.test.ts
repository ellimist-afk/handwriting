import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import type { BlockColumnApi } from "./blockColumnWidthPage";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { decodePng } from "./pngInk";

const APP_CSS = `*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; --icon-size: 16px; --text-on-accent: rgb(255, 255, 255); --interactive-accent: rgb(124, 58, 237); --text-muted: rgb(110, 110, 110); --interactive-normal: rgb(240, 240, 240); }
.theme-light { --mono-rgb-0: 255, 255, 255; --mono-rgb-100: 0, 0, 0; }
.theme-dark { --mono-rgb-0: 0, 0, 0; --mono-rgb-100: 255, 255, 255; }
.pale-accent { --text-on-accent: rgb(20, 20, 20); --interactive-accent: rgb(250, 230, 150); }
button { height: 30px; padding: 4px 12px; }
button:not(.clickable-icon) { background-color: var(--interactive-normal); box-shadow: 0 1px 2px #0003; }
.is-tablet button:not(.clickable-icon, .stepper-button) { padding: 4px 20px; }
.svg-icon { width: var(--icon-size); height: var(--icon-size); }`;

let script = "", browser: Browser;
beforeAll(async () => {
	const here = (name: string): string => fileURLToPath(new URL(name, import.meta.url));
	const out = await build({ entryPoints: [here("./blockColumnWidthPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", alias: { obsidian: here("./blockColumnWidthObsidian.ts") } });
	script = out.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => {
	await browser?.close();
});

async function pressed(theme: string) {
	const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
	try {
		await page.setContent(`<!doctype html><body class="${theme}"></body>`);
		await page.addStyleTag({ content: APP_CSS + REAL_OBSIDIAN_CSS + css });
		await page.addScriptTag({ content: script });
		const look = (press: boolean) =>
			page.evaluate(async (now) => {
				const api = (window as unknown as { blockColumn: BlockColumnApi }).blockColumn;
				const lock = document.querySelector<HTMLElement>(".handwriting-block-lock")!, bin = document.querySelector<HTMLElement>(".handwriting-block-bin")!;
				if (now) lock.click();
				const { errors } = await api.settled();
				const glyph = lock.querySelector("svg")!, size = (el: Element) => [el.getBoundingClientRect().width, el.getBoundingClientRect().height];
				const plate = getComputedStyle(lock, "::before"), touch = getComputedStyle(lock, "::after"), own = getComputedStyle(lock), r = lock.getBoundingClientRect();
				const middle = { x: Math.floor(r.left + r.width / 2), y: Math.floor(r.top + r.height / 2) };
				return {
					closed: lock.getAttribute("aria-pressed") === "true",
					plate: plate.content === "none" ? null : { color: plate.backgroundColor, strength: Number(plate.opacity) },
					lock: { color: own.color, fill: getComputedStyle(glyph).fill },
					sizes: { lock: size(glyph), bin: size(bin.querySelector("svg")!), plate: plate.content === "none" ? null : [parseFloat(plate.width), parseFloat(plate.height)] },
					same: [r.left, r.top, r.width, r.height, touch.inset, own.backgroundColor, own.boxShadow, getComputedStyle(bin).color, getComputedStyle(bin, "::before").content].join(" "),
					middle,
					free: lock.contains(document.elementFromPoint(middle.x, middle.y)),
					errors,
				};
			}, press);
		await page.evaluate(async () => {
			const api = (window as unknown as { blockColumn: BlockColumnApi }).blockColumn;
			await api.mount({ text: `One line.${"\n".repeat(10)}Another line.`, readable: true, paneW: 800, paneH: 600 });
			await api.insert(9);
			for (const button of document.querySelectorAll(".handwriting-block-lock, .handwriting-block-bin"))
				button.insertAdjacentHTML("beforeend", '<svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M0 12h24" stroke-width="12"/></svg>');
		});
		const open = await look(false), closed = await look(true);
		const dot = decodePng(await page.screenshot({ clip: { ...closed.middle, width: 1, height: 1 } }));
		return { open, closed, dot: `rgb(${[...dot.px.subarray(0, 3)].join(", ")})`, again: await look(true) };
	} finally {
		await page.close();
	}
}

const ACCENT = "rgb(124, 58, 237)", WHITE = "rgb(255, 255, 255)", BLACK = "rgb(0, 0, 0)";
it.each([
	["a light theme", "theme-light", ACCENT, WHITE, false],
	["a dark theme", "theme-dark", ACCENT, WHITE, false],
	["a theme with a pale accent", "theme-light pale-accent", "rgb(250, 230, 150)", "rgb(20, 20, 20)", false],
	["Boox mode, a light page", "theme-light handwriting-boox", BLACK, WHITE, true],
	["Boox mode, a dark page", "theme-dark handwriting-boox", WHITE, BLACK, true],
	["a tablet", "theme-light is-mobile is-tablet", ACCENT, WHITE, false],
])("%s: a closed padlock stands on a plate, an open one on none", async (_name, theme, plate, lock, solid) => {
	const { open, closed, dot, again } = await pressed(theme);
	expect([open.closed, closed.closed, again.closed], "premise: the padlock was pressed twice").toEqual([false, true, false]);
	expect({ open: open.sizes, closed: closed.sizes }, "the lock, the bin and the plate, px wide and high").toEqual({
		open: { lock: [20, 20], bin: [20, 20], plate: null },
		closed: { lock: [14, 14], bin: [20, 20], plate: [22, 22] },
	});
	expect(closed.plate?.color, "closed: the plate").toBe(plate);
	if (solid) expect(closed.plate!.strength, "e-ink: a solid plate").toBe(1);
	else {
		expect(closed.plate!.strength, "the plate is seen").toBeGreaterThan(0.3);
		expect(closed.plate!.strength, "ink shows through the plate").toBeLessThan(0.9);
	}
	expect(closed.lock, "closed: the lock in the color that goes on the plate, filled with the plate's own").toEqual({ color: lock, fill: plate });
	expect(closed.free, "premise: nothing stands over the padlock").toBe(true);
	expect(dot, "closed: the lock is on the plate, not under it").toBe(lock);
	for (const now of [open, again]) {
		expect(now.plate, "open: no plate").toBeNull();
		expect(now.lock, "open: the lock as it was").toEqual({ color: "rgb(110, 110, 110)", fill: "none" });
	}
	expect(again.sizes, "open again: the sizes").toEqual(open.sizes);
	expect([closed.same, again.same], "the button's place, its press area and the bin stay").toEqual([open.same, open.same]);
	expect(again.errors).toEqual([]);
});
